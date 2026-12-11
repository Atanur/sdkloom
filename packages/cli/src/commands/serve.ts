// sdkloom serve — a local fake API built from the definition: every operation answers with example data, so other
// teams and every generated SDK can work against it before the real API exists.

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extract } from "@sdkloom/core";
import { textResult, wireName, type Field, type Ir, type Operation, type TypeNode } from "@sdkloom/ir";
import type { Io } from "../io.ts";
import { loadProject, type Project } from "../project.ts";
import { messageOf } from "./build.ts";
import { stringifyLossless } from "@sdkloom/codegen";

/** Ask the fake server for a specific status, e.g. a declared error: `x-sdkloom-status: 404`. */
export const STATUS_HEADER = "x-sdkloom-status";
export const DEFAULT_PORT = 4010;

export interface RunningServer {
  readonly url: string;
  close(): Promise<void>;
}

const PRIMITIVE: Readonly<Record<string, unknown>> = {
  string: "string",
  secret: "secret",
  datetime: "2026-01-01T00:00:00Z",
  date: "2026-01-01",
  uuid: "00000000-0000-4000-8000-000000000000",
  decimal: "1.00",
  int: 1,
  int64: 1,
  number: 1.5,
  bool: true,
};

/** A small valid example of a type: every field present, the first enum value and union variant, one list item. */
export function exampleValue(ir: Ir, node: TypeNode, stack: readonly string[] = []): unknown {
  switch (node.kind) {
    case "primitive":
      // Bytes inside JSON are base64; a whole bytes result is sent raw elsewhere.
      if (node.name === "bytes") return "AAEC";
      if (node.name === "unknown") return { any: ["json"] };
      return PRIMITIVE[node.name] ?? null;
    case "enum":
      return node.values[0] ?? "";
    case "list": {
      const item = exampleValue(ir, node.item, stack);
      return item === null && node.item.kind === "ref" ? [] : [item];
    }
    case "map": {
      const value = exampleValue(ir, node.value, stack);
      return value === null && node.value.kind === "ref" ? {} : { key: value };
    }
    case "object":
      return Object.fromEntries(
        node.fields.flatMap((item: Field): [string, unknown][] => {
          const recursive = item.type.kind === "ref" && stack.includes(item.type.name);
          if (recursive && item.optional) return [];
          if (recursive && item.nullable) return [[wireName(item), null]];
          return [[wireName(item), exampleValue(ir, item.type, stack)]];
        }),
      );
    case "oneOf": {
      const first = node.variants[0];
      return first === undefined ? null : exampleValue(ir, first, stack);
    }
    case "union": {
      const first = node.variants[0];
      if (first === undefined) return {};
      return { ...(exampleValue(ir, { kind: "ref", name: first.type }, stack) as object), [node.discriminator]: first.tag };
    }
    case "ref": {
      if (stack.includes(node.name)) return null;
      const named = ir.types.find((candidate) => candidate.name === node.name);
      return named === undefined ? null : exampleValue(ir, named.type, [...stack, node.name]);
    }
  }
}

function matches(operation: Operation, method: string, path: string): boolean {
  if (operation.method !== method) return false;
  // {name} matches one segment, {+name} one or more.
  const parts = operation.path.split(/(\{[^}]+\})/);
  const pattern = new RegExp(`^${parts.map((part, index) => (index % 2 === 0 ? part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : part.startsWith("{+") ? ".+" : "[^/]+")).join("")}$`);
  return pattern.test(path);
}

function reply(response: ServerResponse, status: number, body?: unknown, binary = false, mediaType?: string): void {
  if (body === undefined) {
    response.writeHead(status);
    response.end();
  } else if (mediaType !== undefined) {
    // A text result (text/csv, application/xml): plain text in the media type the operation asks for.
    response.writeHead(status, { "content-type": mediaType });
    response.end(String(body));
  } else if (binary) {
    response.writeHead(status, { "content-type": "application/octet-stream" });
    response.end(new TextEncoder().encode(String(body)));
  } else {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(stringifyLossless(body));
  }
}

function answer(ir: Ir, request: IncomingMessage, response: ServerResponse, log: (line: string) => void): void {
  const method = request.method ?? "GET";
  const path = (request.url ?? "/").split("?")[0] ?? "/";
  // The most specific template wins: /orders/search before /orders/{id}, whatever the declaration order.
  const operation = ir.operations
    .filter((candidate) => matches(candidate, method, path))
    .sort((a, b) => b.path.replace(/\{[^}]+\}/g, "").length - a.path.replace(/\{[^}]+\}/g, "").length)[0];
  const asked = request.headers[STATUS_HEADER];
  const status = typeof asked === "string" && /^\d{3}$/.test(asked) ? Number(asked) : undefined;
  if (operation === undefined) {
    log(`${method} ${path} → 404 (no operation)`);
    reply(response, 404, { message: `no operation for ${method} ${path}` });
    return;
  }
  if (status !== undefined && (status < 200 || status > 299)) {
    const error = operation.errors.find((candidate) => candidate.status === status);
    log(`${method} ${path} → ${status} (${error?.name ?? "error"}, ${operation.name})`);
    reply(response, status, error?.type === undefined ? { message: `example ${error?.name ?? "error"}` } : exampleValue(ir, error.type));
    return;
  }
  const result = operation.returns;
  const binary = result?.kind === "primitive" && (result.name === "bytes" || result.name === "stream");
  const success = status ?? (result === undefined ? 204 : 200);
  log(`${method} ${path} → ${success} (${operation.name})`);
  const text = textResult(operation);
  reply(response, success, result === undefined ? undefined : binary || text ? "example" : exampleValue(ir, result), binary, text ? operation.accept : undefined);
}

export async function startServer(project: Project, port: number, log: (line: string) => void = () => undefined): Promise<RunningServer> {
  const { ir } = extract(project.definition);
  const server = createServer((request, response) => {
    request.on("data", () => undefined);
    request.on("end", () => {
      try {
        answer(ir, request, response, log);
      } catch (error: unknown) {
        log(`${request.method ?? "GET"} ${request.url ?? "/"} → 500 (${error instanceof Error ? error.message : String(error)})`);
        reply(response, 500, { message: "the fake server could not build an example" });
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", () => resolve()));
  const address = server.address();
  const actual = typeof address === "object" && address !== null ? address.port : port;
  return {
    url: `http://127.0.0.1:${actual}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export async function serveCommand(io: Io, portArg: string | undefined): Promise<number> {
  const port = portArg === undefined ? DEFAULT_PORT : Number(portArg);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    io.err(`--port must be a number between 0 and 65535, got ${String(portArg)}`);
    return 1;
  }
  try {
    const project = await loadProject(io.cwd, io.config);
    const server = await startServer(project, port, (line) => io.out(line));
    const { ir } = extract(project.definition);
    io.out(`fake ${ir.name} API on ${server.url} (example data; ask for a status with the ${STATUS_HEADER} header)`);
    ir.operations.forEach((operation) => io.out(`  ${operation.method.padEnd(6)} ${operation.path}  ${operation.name}`));
    io.out(`point an SDK at it with baseUrl ${server.url}; stop with Ctrl-C`);
    return await new Promise<number>(() => undefined);
  } catch (error: unknown) {
    io.err(messageOf(error));
    return 1;
  }
}
