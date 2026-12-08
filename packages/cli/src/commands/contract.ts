// sdkloom contract — checks the definition against a real (staging) API: every read operation (GET) is called through
// the generated TypeScript SDK, whose decoders are strict, and the answer must decode. Fields the API sends that the
// definition lacks are listed too: they decode (SDKs ignore unknown fields) but the definition is behind.
//
// Read-only is the default. A write operation (POST, PUT, PATCH, DELETE) runs only when it is named in --allow-write,
// with the arguments and body the caller gives in --args, so point those runs at a sandbox or a disposable account.
// Opted-in writes are checked like reads (the answer must decode, extra answer fields are listed) and also on the way
// out: the body that left the SDK must not carry fields the definition lacks, nor leave out fields it requires.
//
// With --openapi <file> the definition is the OpenAPI document (with --overlay, --tags, --operations and --models as in
// `sdkloom import openapi`) instead of the project's, and the check is a drift check: besides answers that do not decode,
// fields the live API sends that the document does not describe count as drift and fail the run. --json prints the
// results for scripts.

import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { kindOfVariant, wireName, type Ir, type Operation, type TypeNode } from "@sdkloom/ir";
import { buildInMemory, writeBuild } from "../build.ts";
import { readConfig } from "../config-input.ts";
import type { Io } from "../io.ts";
import { loadProject } from "../project.ts";
import { messageOf } from "./build.ts";
import { openApiProject } from "./contract-openapi.ts";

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
  /** Write operations to run for real, comma separated, in this order: --allow-write createPet,deletePet. Without it nothing is written. */
  readonly allowWrite?: string | undefined;
  /** An OpenAPI document (JSON) to check against the live API instead of the project's definition: a drift check. */
  readonly openapi?: string | undefined;
  /** An overlay for the document, as for `import openapi`. */
  readonly overlay?: string | undefined;
  /** Subset of the document to check, as for `import openapi`. */
  readonly tags?: string | undefined;
  readonly operations?: string | undefined;
  readonly models?: string | undefined;
  /** Print the results as JSON instead of text. */
  readonly json?: boolean;
}

interface WireRequest {
  readonly body?: unknown;
}

interface Exchange {
  readonly request: WireRequest;
  readonly response: { bytes(): Promise<Uint8Array> };
}

type Transport = (request: WireRequest, options: unknown) => Promise<Exchange["response"]>;

/** Read operations always run; write operations only when the caller opted in. */
export type Access = "read" | "write";

/** What one operation's check found. */
export type ContractResult =
  | { readonly operation: string; readonly access: Access; readonly status: "ok"; readonly unknownFields: readonly string[] }
  | { readonly operation: string; readonly access: Access; readonly status: "differs" | "failed" | "skipped"; readonly message: string };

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

/** Fields of a value that do not fit its type: paths the type does not declare, and paths it requires but the value lacks. */
export interface FieldDrift {
  readonly unknown: readonly string[];
  readonly missing: readonly string[];
}

/** Paths of fields in `value` that the type does not declare, e.g. "$.items[].fee"; each path once. */
export function unknownFields(ir: Ir, type: TypeNode, value: unknown): readonly string[] {
  return fieldDrift(ir, type, value).unknown;
}

/** Compares a JSON value (by JSON field names) with its type: undeclared fields and missing required fields; each path once. */
export function fieldDrift(ir: Ir, type: TypeNode, value: unknown): FieldDrift {
  const unknown = new Set<string>();
  const missing = new Set<string>();
  walk(ir, type, value, "$", unknown, missing);
  return { unknown: [...unknown].sort(), missing: [...missing].sort() };
}

function walk(ir: Ir, type: TypeNode, value: unknown, path: string, unknown: Set<string>, missing: Set<string>): void {
  const named = (name: string): TypeNode | undefined => ir.types.find((candidate) => candidate.name === name)?.type;
  const below = (child: TypeNode, item: unknown, childPath: string): void => walk(ir, child, item, childPath, unknown, missing);
  switch (type.kind) {
    case "ref": {
      const target = named(type.name);
      if (target !== undefined) below(target, value, path);
      break;
    }
    case "list":
      if (Array.isArray(value)) value.forEach((item) => below(type.item, item, `${path}[]`));
      break;
    case "map":
      if (isRecord(value)) Object.values(value).forEach((item) => below(type.value, item, `${path}{}`));
      break;
    case "object":
      if (!isRecord(value)) break;
      for (const [key, item] of Object.entries(value)) {
        const field = type.fields.find((candidate) => wireName(candidate) === key);
        if (field === undefined) unknown.add(`${path}.${key}`);
        else below(field.type, item, `${path}.${key}`);
      }
      type.fields.filter((field) => !field.optional && !(wireName(field) in value)).forEach((field) => missing.add(`${path}.${wireName(field)}`));
      break;
    case "oneOf": {
      // The variant whose JSON kind the value has.
      const kind = Array.isArray(value) ? "array" : value === null ? undefined : typeof value === "object" ? "object" : typeof value;
      const variant = type.variants.find((candidate) => kindOfVariant(ir, candidate) === kind);
      if (variant !== undefined) below(variant, value, path);
      break;
    }
    case "union": {
      if (!isRecord(value)) break;
      const variant = type.variants.find((candidate) => candidate.tag === value[type.discriminator]);
      const target = variant === undefined ? undefined : named(variant.type);
      if (target?.kind === "object") below(target, Object.fromEntries(Object.entries(value).filter(([key]) => key !== type.discriminator)), path);
      break;
    }
    default:
      break;
  }
}

/** The methods that only read (RFC 9110, 9.2.1: safe methods). */
const SAFE_METHODS: readonly string[] = ["GET", "HEAD", "OPTIONS"];

/** Operations that only read: GET, HEAD and OPTIONS, not streamed. */
function readOperations(ir: Ir): readonly Operation[] {
  return ir.operations.filter((operation) => SAFE_METHODS.includes(operation.method) && operation.events === undefined);
}

/** Arguments an operation cannot be called without: its required parameters and its body. */
function missingArgs(operation: Operation, args: Readonly<Record<string, unknown>> | undefined): readonly string[] {
  const params = operation.params.filter((param) => !param.optional && args?.[param.name] === undefined).map((param) => param.name);
  return operation.body !== undefined && args?.["body"] === undefined ? [...params, "body"] : params;
}

/**
 * The write operations named in --allow-write, in the order named. Every name must be a known write operation that
 * has all its arguments: a run that writes is refused as a whole, before any request is sent, when one of them is not.
 */
function writeOperations(ir: Ir, text: string | undefined, allArgs: Readonly<Record<string, unknown>>): readonly Operation[] {
  if (text === undefined) return [];
  const names = text.split(",").map((name) => name.trim());
  if (names.some((name) => name === "")) throw new Error("--allow-write takes operation names separated by commas, e.g. --allow-write createPet,deletePet\nnothing was sent");
  const problems: string[] = [];
  const operations: Operation[] = [];
  for (const name of names) {
    const operation = ir.operations.find((candidate) => candidate.name === name);
    if (operation === undefined) problems.push(`--allow-write ${name}: no such operation`);
    else if (SAFE_METHODS.includes(operation.method)) problems.push(`--allow-write ${name}: ${operation.method} operations only read and are always checked`);
    else if (operation.events !== undefined) problems.push(`--allow-write ${name}: streamed operations cannot be checked`);
    else if (operations.includes(operation)) problems.push(`--allow-write ${name}: named twice`);
    else {
      operations.push(operation);
      const args = allArgs[name];
      const missing = missingArgs(operation, isRecord(args) ? args : undefined);
      if (missing.length > 0) problems.push(`--allow-write ${name}: needs --args for ${missing.join(", ")}`);
    }
  }
  if (problems.length > 0) throw new Error(`${problems.join("\n")}\nnothing was sent`);
  return operations;
}

interface Check {
  readonly ir: Ir;
  readonly call: (operation: Operation, args: unknown) => Promise<unknown>;
  readonly last: () => Exchange | undefined;
}

/** What is wrong with the body the SDK sent for `operation`, if anything: it must fit the definition's body type. */
function requestProblem(ir: Ir, operation: Operation, request: WireRequest): string | undefined {
  if (operation.body === undefined || !(request.body instanceof Uint8Array) || request.body.length === 0) return undefined;
  let sent: unknown;
  try {
    sent = JSON.parse(new TextDecoder().decode(request.body));
  } catch {
    // Not JSON (a bytes or text body): nothing to compare.
    return undefined;
  }
  const drift = fieldDrift(ir, operation.body, sent);
  const parts = [
    ...(drift.unknown.length === 0 ? [] : [`sent ${drift.unknown.join(", ")} (not in the definition)`]),
    ...(drift.missing.length === 0 ? [] : [`left out ${drift.missing.join(", ")} (required by the definition)`]),
  ];
  return parts.length === 0 ? undefined : `the request does not match the definition: ${parts.join("; ")}`;
}

async function checkOperation(check: Check, access: Access, operation: Operation, args: Readonly<Record<string, unknown>> | undefined): Promise<ContractResult> {
  const missing = missingArgs(operation, args);
  if (missing.length > 0) return { operation: operation.name, access, status: "skipped", message: `needs --args for ${missing.join(", ")}` };
  const before = check.last();
  let answerProblem: string | undefined;
  try {
    await check.call(operation, operation.params.length > 0 || operation.body !== undefined ? (args ?? {}) : undefined);
  } catch (error: unknown) {
    const name = error instanceof Error ? error.name : "Error";
    const message = error instanceof Error ? error.message : String(error);
    if (name !== "DecodeError") return { operation: operation.name, access, status: "failed", message: `${name}: ${message}` };
    answerProblem = `the answer does not match the definition: ${message}`;
  }
  const last = check.last();
  const exchange = last === before ? undefined : last;
  const problems = [...(access === "write" && exchange !== undefined ? [requestProblem(check.ir, operation, exchange.request)] : []), answerProblem].filter((problem) => problem !== undefined);
  if (problems.length > 0) return { operation: operation.name, access, status: "differs", message: problems.join("; ") };
  if (operation.returns === undefined || exchange === undefined) return { operation: operation.name, access, status: "ok", unknownFields: [] };
  const text = new TextDecoder().decode(await exchange.response.bytes());
  try {
    return { operation: operation.name, access, status: "ok", unknownFields: text === "" ? [] : unknownFields(check.ir, operation.returns, JSON.parse(text)) };
  } catch {
    // Not JSON (bytes or text results): it decoded, and has no fields to compare.
    return { operation: operation.name, access, status: "ok", unknownFields: [] };
  }
}

/** The JSON the --json flag prints; bumped when its shape changes. */
export const CONTRACT_SCHEMA_VERSION = 1;

/** Against an OpenAPI document, fields the API sends beyond it are drift, not a note. */
function asDrift(results: readonly ContractResult[]): readonly ContractResult[] {
  return results.map((result): ContractResult =>
    result.status === "ok" && result.unknownFields.length > 0
      ? { operation: result.operation, access: result.access, status: "differs", message: `the API also sends ${result.unknownFields.join(", ")} (not in the OpenAPI document)` }
      : result,
  );
}

function report(io: Io, results: readonly ContractResult[]): void {
  for (const result of results) {
    const label = result.access === "write" ? `${result.operation} (write)` : result.operation;
    if (result.status === "ok") {
      io.out(`✓ ${label}${result.unknownFields.length === 0 ? "" : `: the API also sends ${result.unknownFields.join(", ")} (not in the definition)`}`);
      continue;
    }
    io.out(`${result.status === "skipped" ? "-" : "✗"} ${label}: ${result.message}`);
  }
  const count = (status: ContractResult["status"]): number => results.filter((result) => result.status === status).length;
  io.out(`contract: ${count("ok")} match, ${count("differs")} differ, ${count("failed")} failed, ${count("skipped")} skipped`);
  for (const access of ["read", "write"] as const) {
    const of = results.filter((result) => result.access === access);
    if (access === "read" || of.length > 0) io.out(`contract: checked ${of.filter((result) => result.status !== "skipped").length} of ${of.length} ${access} operations`);
  }
}

export async function contractCommand(io: Io, options: ContractOptions): Promise<number> {
  let cleanup: (() => void) | undefined;
  try {
    if (options.baseUrl === undefined) throw new Error("name the API to check: sdkloom contract --base-url https://staging.example.com/v1");
    let dir = io.cwd;
    if (options.openapi !== undefined) {
      const scratch = openApiProject(options.openapi, options, io.cwd);
      if (!scratch.ok) throw new Error(scratch.message);
      dir = scratch.dir;
      cleanup = scratch.cleanup;
    } else if (options.overlay !== undefined || options.tags !== undefined || options.operations !== undefined || options.models !== undefined) {
      throw new Error("--overlay, --tags, --operations and --models select what to check in an OpenAPI document; pass --openapi <file> with them");
    }
    const project = await loadProject(dir);
    const result = buildInMemory(project);
    const typescript = result.targets.find((target) => target.language === "typescript");
    if (typescript === undefined) throw new Error("sdkloom contract calls the API through the TypeScript SDK; add targets.typescript");
    const allArgs = jsonObject(options.args, "--args");
    const writes = writeOperations(result.ir, options.allowWrite, allArgs);
    const config = readConfig(io.cwd, options.config, options.configFile);
    writeBuild(dir, result);

    const sdk = (await import(`${pathToFileURL(join(dir, typescript.outDir, "src", "index.ts")).href}?contract=${Date.now()}`)) as Record<string, unknown>;
    const real = (sdk["fetchTransport"] as () => Transport)();
    const exchanges: Exchange[] = [];
    const recording: Transport = async (request, sendOptions) => {
      const response = await real(request, sendOptions);
      exchanges.push({ request, response });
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
    if (writes.length > 0) io.out(`contract: writing for real: ${writes.map((operation) => `${operation.method} ${operation.name}`).join(", ")} (opted in with --allow-write); use a sandbox or a disposable account`);
    const checked: ContractResult[] = [];
    for (const operation of readOperations(result.ir)) {
      const args = allArgs[operation.name];
      checked.push(await checkOperation(check, "read", operation, isRecord(args) ? args : undefined));
    }
    for (const operation of writes) {
      const args = allArgs[operation.name];
      checked.push(await checkOperation(check, "write", operation, isRecord(args) ? args : undefined));
    }
    const results = options.openapi === undefined ? checked : asDrift(checked);
    // Nothing checked is not a pass: every operation was skipped, or there is none to read.
    const skipped = results.filter((entry) => entry.status === "skipped").map((entry) => entry.operation);
    const problem = !results.some((entry) => entry.status === "ok")
      ? `no ${writes.length === 0 ? "read " : ""}operation was checked; pass --args for the operations that need them`
      : options.strict === true && skipped.length > 0
        ? `--strict: ${skipped.length} read operation${skipped.length === 1 ? " was" : "s were"} not checked: ${skipped.join(", ")}; pass --args for them`
        : undefined;
    const code = problem !== undefined || results.some((entry) => entry.status === "differs" || entry.status === "failed") ? 1 : 0;
    if (options.json === true) io.out(JSON.stringify(jsonReport(options, results, code, problem), null, 2));
    else {
      if (options.openapi !== undefined) io.out(`drift check: ${options.openapi} against the live API`);
      report(io, results);
    }
    if (problem !== undefined) io.err(problem);
    return code;
  } catch (error: unknown) {
    io.err(messageOf(error));
    return 1;
  } finally {
    cleanup?.();
  }
}

/** `ok` is the exit decision (0), so a script reading it and one reading the exit status agree. */
function jsonReport(options: ContractOptions, results: readonly ContractResult[], code: number, problem: string | undefined): Record<string, unknown> {
  const count = (status: ContractResult["status"]): number => results.filter((result) => result.status === status).length;
  return {
    schemaVersion: CONTRACT_SCHEMA_VERSION,
    command: "contract",
    source: options.openapi ?? "definition",
    ok: code === 0,
    drift: count("differs") + count("failed"),
    skipped: count("skipped"),
    ...(problem === undefined ? {} : { error: problem }),
    results,
  };
}
