// Runs JSON scenarios against the generated TypeScript SDK through a real local HTTP server.

import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { canonicalJson } from "@sdkloom/codegen";
import { validateCase } from "@sdkloom/conformance";
import type { Ir, Operation } from "@sdkloom/ir";
import { listFiles } from "./io.ts";

export interface ScenarioOutcome {
  readonly id: string;
  readonly name: string;
  readonly passed: boolean;
  readonly problems: readonly string[];
}

interface Scenario {
  readonly id: string;
  readonly name: string;
  readonly config?: Readonly<Record<string, unknown>>;
  readonly call: { readonly op: string; readonly args: Readonly<Record<string, unknown>> };
  readonly expectRequest?: {
    readonly method: string;
    readonly path: string;
    readonly headers?: Readonly<Record<string, string>>;
    readonly json?: unknown;
  };
  readonly respond: { readonly status: number; readonly headers?: Readonly<Record<string, string>>; readonly json?: unknown };
  readonly expect: { readonly equals?: unknown; readonly error?: string };
}

interface Received {
  readonly method: string;
  readonly url: string;
  readonly headers: IncomingMessage["headers"];
  readonly body: string;
}

type Client = Record<string, ((...args: unknown[]) => Promise<unknown>) | undefined>;
type ClientConstructor = new (options: Readonly<Record<string, unknown>>) => Client;

const SCENARIO_TIMEOUT_MS = 5_000;
let loads = 0;

async function withServer<T>(respond: Scenario["respond"], run: (baseUrl: string, received: () => Received | undefined) => Promise<T>): Promise<T> {
  let received: Received | undefined;
  const server = createServer((request, response) => {
    const chunks: Uint8Array[] = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      received = { method: request.method ?? "", url: request.url ?? "", headers: request.headers, body: chunks.map((chunk) => new TextDecoder().decode(chunk)).join("") };
      response.writeHead(respond.status, { ...(respond.json === undefined ? {} : { "content-type": "application/json" }), ...(respond.headers ?? {}) });
      response.end(respond.json === undefined ? "" : JSON.stringify(respond.json));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  try {
    return await run(`http://127.0.0.1:${port}`, () => received);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function sameJson(a: unknown, b: unknown): boolean {
  if (a === undefined || b === undefined) return a === b;
  return canonicalJson(a) === canonicalJson(b);
}

function requestProblems(expected: Scenario["expectRequest"], received: Received | undefined): string[] {
  if (expected === undefined) return [];
  if (received === undefined) return ["no request reached the server"];
  const body: unknown = received.body === "" ? undefined : JSON.parse(received.body);
  return [
    ...(received.method === expected.method ? [] : [`expected a ${expected.method} request, got ${received.method}`]),
    ...(received.url === expected.path ? [] : [`expected path ${expected.path}, got ${received.url}`]),
    ...Object.entries(expected.headers ?? {})
      .filter(([name, value]) => received.headers[name.toLowerCase()] !== value)
      .map(([name, value]) => `expected header ${name}: ${value}, got ${String(received.headers[name.toLowerCase()])}`),
    ...(expected.json === undefined || sameJson(body, expected.json) ? [] : [`expected request body ${JSON.stringify(expected.json)}, got ${received.body}`]),
  ];
}

function resultProblems(expect: Scenario["expect"], result: unknown, error: unknown): string[] {
  if (expect.error !== undefined) {
    if (error === undefined) return [`expected error ${expect.error}, got a result`];
    const name = error instanceof Error ? error.name : String(error);
    return name === expect.error ? [] : [`expected error ${expect.error}, got ${name}`];
  }
  if (error !== undefined) return [`expected a result, got ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`];
  const actual: unknown = JSON.parse(JSON.stringify(result ?? null));
  return sameJson(actual, expect.equals) ? [] : [`expected result ${JSON.stringify(expect.equals)}, got ${JSON.stringify(actual)}`];
}

function hasArgs(operation: Operation): boolean {
  return operation.params.length > 0 || operation.body !== undefined;
}

async function runScenario(scenario: Scenario, Client: ClientConstructor, ir: Ir): Promise<ScenarioOutcome> {
  const operation = ir.operations.find((candidate) => candidate.name === scenario.call.op);
  if (operation === undefined) return { id: scenario.id, name: scenario.name, passed: false, problems: [`unknown operation ${scenario.call.op}`] };

  return withServer(scenario.respond, async (baseUrl, received) => {
    const client = new Client({ ...(scenario.config ?? {}), baseUrl, timeoutMs: SCENARIO_TIMEOUT_MS });
    let result: unknown;
    let error: unknown;
    try {
      result = await (hasArgs(operation) ? client[operation.name]?.(scenario.call.args) : client[operation.name]?.());
    } catch (caught: unknown) {
      error = caught;
    }
    const problems = [...requestProblems(scenario.expectRequest, received()), ...resultProblems(scenario.expect, result, error)];
    return { id: scenario.id, name: scenario.name, passed: problems.length === 0, problems };
  });
}

export async function runScenarios(root: string, dir: string, outDir: string, ir: Ir): Promise<ScenarioOutcome[]> {
  const files = listFiles(join(root, dir)).filter((path) => path.endsWith(".json"));
  if (files.length === 0) return [];

  loads += 1;
  const sdk = (await import(`${pathToFileURL(join(root, outDir, "src", "index.ts")).href}?load=${loads}`)) as Record<string, unknown>;
  const Client = sdk[`${ir.name}Client`] as ClientConstructor;

  const outcomes: ScenarioOutcome[] = [];
  for (const path of files) {
    const id = path.replace(/\.json$/, "");
    const value: unknown = JSON.parse(readFileSync(join(root, dir, path), "utf8"));
    const issues = validateCase(value);
    outcomes.push(issues.length > 0 ? { id, name: id, passed: false, problems: issues } : await runScenario(value as Scenario, Client, ir));
  }
  return outcomes;
}
