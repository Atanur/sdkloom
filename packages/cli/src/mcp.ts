// A small Model Context Protocol server over stdio (newline-delimited JSON-RPC 2.0, Node.js built-ins only). Its tools
// are the CLI contracts (contracts.ts): each call runs that exact sdkloom command in the project directory and returns
// what it printed, with the parsed JSON document as structured content. It is optional and stateless: nothing here
// publishes, records or calls a real API, and every argument is checked against the contract before anything runs.

import type { Io } from "./io.ts";
import { argvFor, CONTRACTS, inputSchema, type CliContract } from "./contracts.ts";

/** The protocol revisions this server speaks, newest first; a client asking for another gets the newest. */
export const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;

export type RunCli = (argv: readonly string[], io: Io) => Promise<number>;

export interface McpContext {
  /** The project directory every tool runs in. */
  readonly root: string;
  readonly version: string;
  readonly runCli: RunCli;
  readonly contracts?: readonly CliContract[];
}

interface Request {
  readonly jsonrpc: "2.0";
  readonly id?: string | number | null;
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

export const PARSE_ERROR = -32700;
export const INVALID_REQUEST = -32600;
export const METHOD_NOT_FOUND = -32601;
export const INVALID_PARAMS = -32602;

const reply = (id: Request["id"], result: unknown): Record<string, unknown> => ({ jsonrpc: "2.0", id: id ?? null, result });
const failure = (id: Request["id"] | undefined, code: number, message: string): Record<string, unknown> => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

function isRequest(value: unknown): value is Request {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const message = value as Record<string, unknown>;
  const params = message["params"];
  return message["jsonrpc"] === "2.0" && typeof message["method"] === "string" && (params === undefined || (typeof params === "object" && params !== null && !Array.isArray(params)));
}

const INSTRUCTIONS = [
  "Tools run sdkloom commands in one SDK project. Start with build_check and docs_coverage; release_check before a release.",
  "Every tool is local: none publishes packages or calls a real API. Tools marked writes-project change generated files.",
].join(" ");

function toolOf(contract: CliContract): Record<string, unknown> {
  return {
    name: contract.tool,
    title: contract.title,
    description: `${contract.description} Runs: sdkloom ${[...contract.command, ...contract.fixed].join(" ")}.`,
    inputSchema: inputSchema(contract),
    annotations: { title: contract.title, readOnlyHint: contract.effect === "read-only", destructiveHint: false, idempotentHint: true, openWorldHint: false },
  };
}

async function callTool(contract: CliContract, input: unknown, context: McpContext): Promise<Record<string, unknown>> {
  const argv = argvFor(contract, input, context.root);
  if (!argv.ok) return { content: [{ type: "text", text: argv.message }], isError: true };
  const out: string[] = [];
  const err: string[] = [];
  const code = await context.runCli(argv.argv, { cwd: context.root, out: (line) => out.push(line), err: (line) => err.push(line) });
  const stdout = out.join("\n");
  let structured: unknown;
  if (contract.json) {
    try {
      structured = JSON.parse(stdout);
    } catch {
      structured = undefined;
    }
  }
  const text = [stdout, ...(err.length === 0 ? [] : [`stderr:\n${err.join("\n")}`]), `exit ${code}: ${contract.exitCodes[String(code)] ?? "unexpected"}`].filter((part) => part !== "").join("\n\n");
  return {
    content: [{ type: "text", text }],
    ...(typeof structured === "object" && structured !== null && !Array.isArray(structured) ? { structuredContent: structured } : {}),
    isError: code !== 0,
  };
}

/** The answer to one message; undefined for notifications, which get none. */
export async function handleMessage(message: unknown, context: McpContext): Promise<Record<string, unknown> | undefined> {
  if (!isRequest(message)) return failure(undefined, INVALID_REQUEST, "not a JSON-RPC 2.0 request");
  if (message.id === undefined) return undefined;
  const contracts = context.contracts ?? CONTRACTS;
  switch (message.method) {
    case "initialize": {
      const asked = message.params?.["protocolVersion"];
      const protocolVersion = (PROTOCOL_VERSIONS as readonly unknown[]).includes(asked) ? asked : PROTOCOL_VERSIONS[0];
      return reply(message.id, { protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: { name: "sdkloom", version: context.version }, instructions: INSTRUCTIONS });
    }
    case "ping":
      return reply(message.id, {});
    case "tools/list":
      return reply(message.id, { tools: contracts.map(toolOf) });
    case "tools/call": {
      const name = message.params?.["name"];
      const contract = contracts.find((candidate) => candidate.tool === name);
      if (contract === undefined) return failure(message.id, INVALID_PARAMS, `unknown tool: ${String(name)}`);
      return reply(message.id, await callTool(contract, message.params?.["arguments"], context));
    }
    default:
      return failure(message.id, METHOD_NOT_FOUND, `method not found: ${message.method}`);
  }
}

/** Splits a byte stream into lines, whatever the chunking. */
async function* lines(input: AsyncIterable<Uint8Array | string>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of input) {
    buffer += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      yield buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
    }
  }
  if (buffer.trim() !== "") yield buffer;
}

/** Serves messages from `input`, one per line, writing one answer per line; requests are answered in order. */
export async function serveMcp(input: AsyncIterable<Uint8Array | string>, write: (line: string) => void, context: McpContext): Promise<void> {
  for await (const line of lines(input)) {
    if (line.trim() === "") continue;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      write(JSON.stringify(failure(null, PARSE_ERROR, "invalid JSON")));
      continue;
    }
    const answer = await handleMessage(message, context).catch((error: unknown) => failure(undefined, -32603, error instanceof Error ? error.message : String(error)));
    if (answer !== undefined) write(JSON.stringify(answer));
  }
}
