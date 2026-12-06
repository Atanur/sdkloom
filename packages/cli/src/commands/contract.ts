// sdkloom contract — checks the definition against a real (staging) API: every read operation (GET) is called through
// the generated TypeScript SDK, whose decoders are strict, and the answer must decode. Fields the API sends that the
// definition lacks are listed too: they decode (SDKs ignore unknown fields) but the definition is behind.

import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { kindOfVariant, wireName, type Ir, type Operation, type TypeNode } from "@sdkloom/ir";
import { buildInMemory, writeBuild } from "../build.ts";
import { readConfig } from "../config-input.ts";
import type { Io } from "../io.ts";
import { loadProject } from "../project.ts";
import { messageOf } from "./build.ts";

export interface ContractOptions {
  /** Arguments per operation, as JSON: { "getPayment": { "id": "pay_1" } }. */
  readonly args: string | undefined;
  /** Client settings, as JSON (credentials for the staging API). */
  readonly config: string | undefined;
  /** Client settings in a file (or "-" for standard input), keeping credentials out of shell history. */
  readonly configFile: string | undefined;
  readonly baseUrl: string | undefined;
  /** Fail when any read operation was skipped (for CI): by default skipped operations only count when nothing was checked. */
  readonly strict?: boolean;
}

interface Exchange {
  readonly response: { bytes(): Promise<Uint8Array> };
}

type Transport = (request: unknown, options: unknown) => Promise<Exchange["response"]>;

/** What one operation's check found. */
export type ContractResult =
  | { readonly operation: string; readonly status: "ok"; readonly unknownFields: readonly string[] }
  | { readonly operation: string; readonly status: "differs" | "failed" | "skipped"; readonly message: string };

function jsonObject(text: string | undefined, flag: string): Record<string, unknown> {
  if (text === undefined) return {};
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    // The parser's message quotes the text, which may hold credentials.
    throw new Error(`${flag} is not valid JSON`);
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${flag} must be a JSON object`);
  return value as Record<string, unknown>;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Paths of fields in `value` that the type does not declare, e.g. "$.items[].fee"; each path once. */
export function unknownFields(ir: Ir, type: TypeNode, value: unknown, path = "$", found: Set<string> = new Set()): readonly string[] {
  const named = (name: string): TypeNode | undefined => ir.types.find((candidate) => candidate.name === name)?.type;
  switch (type.kind) {
    case "ref": {
      const target = named(type.name);
      if (target !== undefined) unknownFields(ir, target, value, path, found);
      break;
    }
    case "list":
      if (Array.isArray(value)) value.forEach((item) => unknownFields(ir, type.item, item, `${path}[]`, found));
      break;
    case "map":
      if (isRecord(value)) Object.values(value).forEach((item) => unknownFields(ir, type.value, item, `${path}{}`, found));
      break;
    case "object":
      if (!isRecord(value)) break;
      for (const [key, item] of Object.entries(value)) {
        const field = type.fields.find((candidate) => wireName(candidate) === key);
        if (field === undefined) found.add(`${path}.${key}`);
        else unknownFields(ir, field.type, item, `${path}.${key}`, found);
      }
      break;
    case "oneOf": {
      // The variant whose JSON kind the value has.
      const kind = Array.isArray(value) ? "array" : value === null ? undefined : typeof value === "object" ? "object" : typeof value;
      const variant = type.variants.find((candidate) => kindOfVariant(ir, candidate) === kind);
      if (variant !== undefined) unknownFields(ir, variant, value, path, found);
      break;
    }
    case "union": {
      if (!isRecord(value)) break;
      const variant = type.variants.find((candidate) => candidate.tag === value[type.discriminator]);
      const target = variant === undefined ? undefined : named(variant.type);
      if (target?.kind === "object") unknownFields(ir, target, Object.fromEntries(Object.entries(value).filter(([key]) => key !== type.discriminator)), path, found);
      break;
    }
    default:
      break;
  }
  return [...found].sort();
}

/** Operations that only read: GET and not streamed. */
function readOperations(ir: Ir): readonly Operation[] {
  return ir.operations.filter((operation) => operation.method === "GET" && operation.events === undefined);
}

function missingArgs(operation: Operation, args: Readonly<Record<string, unknown>> | undefined): readonly string[] {
  return operation.params.filter((param) => !param.optional && args?.[param.name] === undefined).map((param) => param.name);
}

interface Check {
  readonly ir: Ir;
  readonly call: (operation: Operation, args: unknown) => Promise<unknown>;
  readonly last: () => Exchange | undefined;
}

async function checkOperation(check: Check, operation: Operation, args: Readonly<Record<string, unknown>> | undefined): Promise<ContractResult> {
  const missing = missingArgs(operation, args);
  if (missing.length > 0) return { operation: operation.name, status: "skipped", message: `needs --args for ${missing.join(", ")}` };
  const before = check.last();
  try {
    await check.call(operation, operation.params.length > 0 ? (args ?? {}) : undefined);
  } catch (error: unknown) {
    const name = error instanceof Error ? error.name : "Error";
    const message = error instanceof Error ? error.message : String(error);
    return name === "DecodeError" ? { operation: operation.name, status: "differs", message } : { operation: operation.name, status: "failed", message: `${name}: ${message}` };
  }
  const exchange = check.last();
  if (operation.returns === undefined || exchange === undefined || exchange === before) return { operation: operation.name, status: "ok", unknownFields: [] };
  const text = new TextDecoder().decode(await exchange.response.bytes());
  try {
    return { operation: operation.name, status: "ok", unknownFields: text === "" ? [] : unknownFields(check.ir, operation.returns, JSON.parse(text)) };
  } catch {
    // Not JSON (bytes or text results): it decoded, and has no fields to compare.
    return { operation: operation.name, status: "ok", unknownFields: [] };
  }
}

function report(io: Io, results: readonly ContractResult[]): void {
  for (const result of results) {
    if (result.status === "ok") {
      io.out(`✓ ${result.operation}${result.unknownFields.length === 0 ? "" : `: the API also sends ${result.unknownFields.join(", ")} (not in the definition)`}`);
      continue;
    }
    const detail = result.status === "differs" ? `the answer does not match the definition: ${result.message}` : result.message;
    io.out(`${result.status === "skipped" ? "-" : "✗"} ${result.operation}: ${detail}`);
  }
  const count = (status: ContractResult["status"]): number => results.filter((result) => result.status === status).length;
  io.out(`contract: ${count("ok")} match, ${count("differs")} differ, ${count("failed")} failed, ${count("skipped")} skipped`);
  io.out(`contract: checked ${results.length - count("skipped")} of ${results.length} read operations`);
}

export async function contractCommand(io: Io, options: ContractOptions): Promise<number> {
  try {
    if (options.baseUrl === undefined) throw new Error("name the API to check: sdkloom contract --base-url https://staging.example.com/v1");
    const project = await loadProject(io.cwd);
    const result = buildInMemory(project);
    const typescript = result.targets.find((target) => target.language === "typescript");
    if (typescript === undefined) throw new Error("sdkloom contract calls the API through the TypeScript SDK; add targets.typescript");
    const allArgs = jsonObject(options.args, "--args");
    const config = readConfig(io.cwd, options.config, options.configFile);
    writeBuild(io.cwd, result);

    const sdk = (await import(`${pathToFileURL(join(io.cwd, typescript.outDir, "src", "index.ts")).href}?contract=${Date.now()}`)) as Record<string, unknown>;
    const real = (sdk["fetchTransport"] as () => Transport)();
    const exchanges: Exchange[] = [];
    const recording: Transport = async (request, sendOptions) => {
      const response = await real(request, sendOptions);
      exchanges.push({ response });
      return response;
    };
    const Client = sdk[`${result.ir.name}Client`] as new (settings: object) => Record<string, (args?: unknown) => Promise<unknown>>;
    const client = new Client({ ...config, baseUrl: options.baseUrl, transport: recording });
    const check: Check = {
      ir: result.ir,
      call: async (operation, args) => {
        const method = client[operation.name];
        if (typeof method !== "function") throw new Error(`the TypeScript SDK has no method ${operation.name}`);
        return method.call(client, args);
      },
      last: () => exchanges.at(-1),
    };
    const results: ContractResult[] = [];
    for (const operation of readOperations(result.ir)) {
      const args = allArgs[operation.name];
      results.push(await checkOperation(check, operation, isRecord(args) ? args : undefined));
    }
    report(io, results);
    // Nothing checked is not a pass: every operation was skipped, or there is none to read.
    if (!results.some((entry) => entry.status === "ok")) {
      io.err("no read operation was checked; pass --args for the operations that need them");
      return 1;
    }
    const skipped = results.filter((entry) => entry.status === "skipped").map((entry) => entry.operation);
    if (options.strict === true && skipped.length > 0) {
      io.err(`--strict: ${skipped.length} read operation${skipped.length === 1 ? " was" : "s were"} not checked: ${skipped.join(", ")}; pass --args for them`);
      return 1;
    }
    return results.some((entry) => entry.status === "differs" || entry.status === "failed") ? 1 : 0;
  } catch (error: unknown) {
    io.err(messageOf(error));
    return 1;
  }
}
