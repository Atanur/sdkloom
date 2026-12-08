// sdkloom record <operation> — calls the real API once through the generated TypeScript SDK and saves what happened as
// a scenario, so every language is tested against a real answer. Secret config values (t.secret) never reach the file:
// they are replaced by a placeholder everywhere, in the config, the request and the response, so the scenario still
// replays consistently. Everything else that would leak once the scenario is committed (a bearer token an OAuth
// middleware fetched, cookies, personal data in a body) is redacted by default; see record-redact.ts and --keep.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseLossless, stringifyLossless } from "@sdkloom/codegen";
import type { Ir } from "@sdkloom/ir";
import { buildInMemory, writeBuild } from "../build.ts";
import { readConfig } from "../config-input.ts";
import { listFiles, type Io } from "../io.ts";
import { loadProject } from "../project.ts";
import { messageOf } from "./build.ts";
import { createReport, describeKept, keepsHeader, parsePolicy, redactJson, redactQuery, type RedactPolicy, type RedactReport } from "./record-redact.ts";

export const SECRET_PLACEHOLDER = "recorded-secret";
const DROPPED_RESPONSE_HEADERS = new Set(["date", "content-length", "connection", "keep-alive", "transfer-encoding", "server", "content-type", "content-encoding"]);

interface Request {
  readonly method: string;
  readonly url: string;
  readonly headers: readonly (readonly [string, string])[];
  readonly body?: unknown;
}

interface Response {
  readonly status: number;
  readonly headers: readonly (readonly [string, string])[];
  bytes(): Promise<Uint8Array>;
}

type Transport = (request: Request, options: unknown) => Promise<Response>;

export interface RecordOptions {
  readonly operation: string | undefined;
  readonly args: string | undefined;
  readonly config: string | undefined;
  readonly configFile: string | undefined;
  readonly baseUrl: string | undefined;
  /** Comma-separated: tokens, cookies, pii, all, or header and field names to save as they are. */
  readonly keep?: string | undefined;
  /** Comma-separated header and field names to redact in addition to the defaults. */
  readonly redact?: string | undefined;
}

/**
 * The saved copies of one value must stay equal, so each goes through the same redaction: the scenario is masked first
 * (a known secret is replaced whole, never cut up by a pattern), then these parts are redacted.
 */
function redactScenario(masked: Record<string, unknown>, policy: RedactPolicy, report: RedactReport): Record<string, unknown> {
  const call = masked["call"] as { op: string; args: unknown };
  const expectRequest = masked["expectRequest"] as { path: string; json?: unknown };
  const respond = masked["respond"] as { json?: unknown };
  const expected = masked["expect"] as { equals?: unknown };
  return {
    ...masked,
    call: { ...call, args: redactJson(call.args, policy, "call arguments", report) },
    expectRequest: {
      ...expectRequest,
      path: redactQuery(expectRequest.path, policy, report),
      ...("json" in expectRequest ? { json: redactJson(expectRequest.json, policy, "request body", report) } : {}),
    },
    respond: { ...respond, ...("json" in respond ? { json: redactJson(respond.json, policy, "response body", report) } : {}) },
    expect: "equals" in expected ? { equals: redactJson(expected.equals, policy, "response body", report) } : expected,
  };
}

function parseJson(text: string | undefined, flag: string): Record<string, unknown> {
  if (text === undefined) return {};
  const value: unknown = parseLossless(text);
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${flag} must be a JSON object`);
  return value as Record<string, unknown>;
}

function secretValues(ir: Ir, config: Readonly<Record<string, unknown>>): string[] {
  return ir.middlewares
    .flatMap((middleware) => middleware.config)
    .filter((field) => field.type.kind === "primitive" && field.type.name === "secret")
    .map((field) => config[field.name])
    .filter((value): value is string => typeof value === "string" && value !== "");
}

/** Every form a secret can take in the saved JSON: as is, JSON-escaped, URL-encoded and in Base64 (Basic auth). */
function forms(secret: string): [string, string][] {
  const placeholder = SECRET_PLACEHOLDER;
  const base64 = (value: string): string => {
    let binary = "";
    new TextEncoder().encode(value).forEach((byte) => (binary += String.fromCharCode(byte)));
    return btoa(binary);
  };
  return [
    [JSON.stringify(secret).slice(1, -1), placeholder],
    [secret, placeholder],
    [encodeURIComponent(secret), placeholder],
    [base64(secret), base64(placeholder)],
  ];
}

/** Replaces every form of every secret, longest first, so a secret that contains another leaves nothing behind. */
function mask(text: string, secrets: readonly string[], basicUsers: readonly string[]): string {
  const pairs = [
    ...secrets.flatMap(forms),
    ...basicUsers.flatMap((user) => secrets.map((secret): [string, string] => {
      const encode = (value: string): string => {
        let binary = "";
        new TextEncoder().encode(value).forEach((byte) => (binary += String.fromCharCode(byte)));
        return btoa(binary);
      };
      return [encode(`${user}:${secret}`), encode(`${user}:${SECRET_PLACEHOLDER}`)];
    })),
  ]
    .filter(([from]) => from !== "")
    .sort(([a], [b]) => b.length - a.length);
  return pairs.reduce((masked, [from, to]) => masked.split(from).join(to), text);
}

/** Said before the file is written, so the author knows what is about to be saved. Names only, never values. */
function announceRedactions(io: Io, report: RedactReport, policy: RedactPolicy, hasBody: boolean): void {
  const lines = report.lines();
  if (lines.length > 0) io.out(`redacting before saving (use --keep <tokens|cookies|pii|all|name> to save them as they are): ${lines.join("; ")}`);
  const kept = describeKept(policy);
  if (kept !== undefined) io.out(`  warning: --keep ${kept}: matching tokens, cookies or personal data are saved as they are; do not commit this scenario unless they are test data`);
  if (hasBody) io.out("  warning: only known token and personal-data fields are redacted; free text, ids and URL paths are saved as they are, so review the scenario before committing it");
}

function nextId(root: string, dir: string, operation: string): string {
  const numbers = listFiles(join(root, dir)).map((path) => Number(/^(\d+)-/.exec(path)?.[1] ?? 0));
  const kebab = operation.replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/[^A-Za-z0-9]+/g, "-").toLowerCase();
  return `${String(Math.max(0, ...numbers) + 1).padStart(4, "0")}-${kebab}-recorded`;
}

export async function recordCommand(io: Io, options: RecordOptions): Promise<number> {
  try {
    const policy = parsePolicy(options.keep, options.redact);
    const report = createReport();
    const project = await loadProject(io.cwd, io.config);
    const result = buildInMemory(project);
    const typescript = result.targets.find((target) => target.language === "typescript");
    if (typescript === undefined) throw new Error("sdkloom record calls the API through the TypeScript SDK; add targets.typescript");
    const operation = result.ir.operations.find((candidate) => candidate.name === options.operation);
    if (operation === undefined) throw new Error(`name an operation to record: ${result.ir.operations.map((candidate) => candidate.name).join(", ")}`);
    const args = parseJson(options.args, "--args");
    const config = readConfig(io.cwd, options.config, options.configFile);
    writeBuild(io.cwd, result);

    const sdk = (await import(`${pathToFileURL(join(io.cwd, typescript.outDir, "src", "index.ts")).href}?record=${Date.now()}`)) as Record<string, unknown>;
    const fetchTransport = sdk["fetchTransport"] as () => Transport;
    const Client = sdk[`${result.ir.name}Client`] as new (settings: object) => Record<string, (args?: object) => Promise<unknown>>;
    const encodeJson = ((await import(`${pathToFileURL(join(io.cwd, typescript.outDir, "src", "runtime", "models.ts")).href}?record=${Date.now()}`)) as { encodeJson: (value: unknown) => Uint8Array }).encodeJson;
    const real = fetchTransport();
    const exchanges: { request: Request; response: Response }[] = [];
    const recording: Transport = async (request, sendOptions) => {
      const response = await real(request, sendOptions);
      exchanges.push({ request, response });
      return response;
    };
    const client = new Client({ ...config, ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }), transport: recording });
    const method = client[operation.name];
    let expect: Record<string, unknown>;
    try {
      const hasArgs = operation.params.length > 0 || operation.body !== undefined;
      const value = await (hasArgs ? method?.call(client, args) : method?.call(client));
      expect = { equals: value === undefined ? null : parseLossless(new TextDecoder().decode(encodeJson(value))) };
    } catch (error: unknown) {
      if (!(error instanceof Error) || exchanges.length === 0) throw error;
      expect = { error: error.name };
    }
    const last = exchanges[exchanges.length - 1];
    if (last === undefined) throw new Error("no request reached the API");
    const secrets = secretValues(result.ir, config);
    const request = last.request;
    const url = new URL(request.url);
    const server = result.ir.servers.find((candidate) => candidate.name === result.ir.defaultServer)?.url ?? url.origin;
    const basePath = new URL(options.baseUrl ?? server).pathname.replace(/\/$/, "");
    const requestBody = request.body instanceof Uint8Array && request.body.length > 0 ? new TextDecoder().decode(request.body) : undefined;
    const responseText = new TextDecoder().decode(await last.response.bytes());
    const users = Object.values(config).filter((value): value is string => typeof value === "string" && !secrets.includes(value));
    const carriesKnownSecret = (value: string): boolean => mask(value, secrets, users) !== value;
    const requestHeaders = request.headers.filter(([name, value]) => keepsHeader(name, value, policy, "request headers", report, carriesKnownSecret));
    const responseHeaders = last.response.headers
      .filter(([name]) => !DROPPED_RESPONSE_HEADERS.has(name.toLowerCase()))
      .filter(([name, value]) => keepsHeader(name, value, policy, "response headers", report, carriesKnownSecret));
    const scenarioDir = project.config.scenarios ?? "scenarios";
    const id = nextId(io.cwd, scenarioDir, operation.name);
    const isJson = (text: string): boolean => {
      try {
        JSON.parse(text);
        return text !== "";
      } catch {
        return false;
      }
    };
    const scenario = {
      id,
      name: `${operation.name} as the real API answered it`,
      level: "MUST",
      requirements: ["recorded"],
      config: Object.fromEntries(Object.entries(config).map(([key, value]) => [key, typeof value === "string" && secrets.includes(value) ? SECRET_PLACEHOLDER : value])),
      call: { op: operation.name, args },
      expectRequest: {
        method: request.method,
        path: `${url.pathname.slice(basePath.length)}${url.search}`,
        headers: Object.fromEntries(requestHeaders.map(([name, value]) => [name.toLowerCase(), value])),
        ...(requestBody !== undefined && isJson(requestBody) ? { json: parseLossless(requestBody) } : {}),
      },
      respond: {
        status: last.response.status,
        ...(responseHeaders.length === 0 ? {} : { headers: Object.fromEntries(responseHeaders) }),
        ...(isJson(responseText) ? { json: parseLossless(responseText) } : {}),
      },
      expect,
    };
    const masked = parseLossless(mask(stringifyLossless(scenario), secrets, users)) as Record<string, unknown>;
    const text = mask(`${stringifyLossless(redactScenario(masked, policy, report), 2)}\n`, secrets, users);
    const path = join(io.cwd, scenarioDir, `${id}.json`);
    if (existsSync(path)) throw new Error(`${scenarioDir}/${id}.json already exists`);
    announceRedactions(io, report, policy, responseText !== "");
    mkdirSync(join(io.cwd, scenarioDir), { recursive: true });
    writeFileSync(path, text);
    io.out(`recorded ${operation.name} (HTTP ${last.response.status}) in ${scenarioDir}/${id}.json${secrets.length === 0 ? "" : `; ${secrets.length} secret value${secrets.length === 1 ? "" : "s"} replaced by "${SECRET_PLACEHOLDER}"`}`);
    return 0;
  } catch (error: unknown) {
    io.err(messageOf(error));
    return 1;
  }
}
