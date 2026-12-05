// Runs scenarios against the generated TypeScript SDK through a real local HTTP server.

import { createServer } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Ir } from "@sdkloom/ir";
import type { CallOutcome, Observation, Received, Scenario } from "./scenarios.ts";
import type { SchemaSample } from "./schema.ts";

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

type Encode = (value: unknown) => Uint8Array;

/** The result as it would go over the wire, using the SDK's own encoder so every language is compared the same way. */
function wire(value: unknown, encode: Encode): unknown {
  if (value === undefined || value === null || value instanceof Uint8Array) return value ?? null;
  return JSON.parse(new TextDecoder().decode(encode(value))) as unknown;
}

async function call(client: Client, scenario: Scenario, hasArgs: boolean, encode: Encode): Promise<CallOutcome> {
  const op = scenario.call.op;
  if (client[op] === undefined) return { ok: false, error: "UnknownOperation", message: op };
  try {
    const value = await (hasArgs ? client[op]?.(scenario.call.args) : client[op]?.());
    return { ok: true, value: wire(value, encode) };
  } catch (error: unknown) {
    return error instanceof Error ? { ok: false, error: error.name, message: error.message } : { ok: false, error: String(error), message: "" };
  }
}

export async function observeTypeScript(root: string, outDir: string, ir: Ir, scenarios: readonly Scenario[]): Promise<Map<string, Observation>> {
  loads += 1;
  const sdk = (await import(`${pathToFileURL(join(root, outDir, "src", "index.ts")).href}?load=${loads}`)) as Record<string, unknown>;
  const Client = sdk[`${ir.name}Client`] as ClientConstructor;
  const runtime = (await import(`${pathToFileURL(join(root, outDir, "src", "runtime", "models.ts")).href}?load=${loads}`)) as { encodeJson: Encode };

  const observations = new Map<string, Observation>();
  for (const scenario of scenarios) {
    const operation = ir.operations.find((candidate) => candidate.name === scenario.call.op);
    const hasArgs = operation !== undefined && (operation.params.length > 0 || operation.body !== undefined);
    const observation = await withServer(scenario.respond, async (baseUrl, received) => {
      const client = new Client({ ...(scenario.config ?? {}), baseUrl, timeoutMs: SCENARIO_TIMEOUT_MS });
      const outcome = await call(client, scenario, hasArgs, runtime.encodeJson);
      const seen = received();
      return seen === undefined ? { outcome } : { received: seen, outcome };
    });
    observations.set(scenario.id, observation);
  }
  return observations;
}

/** Decodes and re-encodes every schema sample with the generated TypeScript SDK. */
export async function roundTripTypeScript(root: string, outDir: string, samples: readonly SchemaSample[]): Promise<Map<string, CallOutcome>> {
  loads += 1;
  const models = (await import(`${pathToFileURL(join(root, outDir, "src", "models.ts")).href}?load=${loads}`)) as Record<string, unknown>;
  const runtime = (await import(`${pathToFileURL(join(root, outDir, "src", "runtime", "models.ts")).href}?load=${loads}`)) as { encodeJson: Encode };
  return new Map(
    samples.map((sample): [string, CallOutcome] => {
      const decode = models[`decode${sample.type}`] as ((value: unknown) => unknown) | undefined;
      if (decode === undefined) return [sample.id, { ok: false, error: "MissingDecoder", message: `decode${sample.type}` }];
      try {
        return [sample.id, { ok: true, value: wire(decode(sample.value), runtime.encodeJson) }];
      } catch (error: unknown) {
        return [sample.id, error instanceof Error ? { ok: false, error: error.name, message: error.message } : { ok: false, error: String(error), message: "" }];
      }
    }),
  );
}
