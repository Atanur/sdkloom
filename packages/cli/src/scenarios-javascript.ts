// Runs scenarios against the generated TypeScript SDK as the JavaScript npm ships, on every Node.js version under test.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pagedItems, type Ir } from "@sdkloom/ir";
import { toJavaScript } from "@sdkloom/packager";
import type { TargetBuild } from "./build.ts";
import { spawnCommand } from "./runtimes.ts";
import { answersOf, type CallOutcome, type Observation, type Scenario } from "./scenarios.ts";
import type { SchemaSample } from "./schema.ts";
import { parseLossless, stringifyLossless } from "@sdkloom/codegen";

const HARNESS = join(import.meta.dirname, "js", "harness.mjs");
const RUN_TIMEOUT_MS = 120_000;
const SOURCE_DIR = "src/";

/** Writes the TypeScript SDK's src/ as plain ES modules into dir; returns dir. */
export function writeJavaScript(target: TargetBuild, dir: string): string {
  const sources = new Map([...target.files].filter(([path]) => path.startsWith(SOURCE_DIR)).map(([path, text]): [string, string] => [path.slice(SOURCE_DIR.length), text]));
  for (const [path, text] of toJavaScript(sources)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  writeFileSync(join(dir, "package.json"), `${JSON.stringify({ type: "module" })}\n`);
  return dir;
}

function runHarness(node: readonly string[], plan: unknown, what: string): string {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "NODE_TEST_CONTEXT"));
  const result = spawnCommand(node, [HARNESS], { input: stringifyLossless(plan), env, timeout: RUN_TIMEOUT_MS });
  if (result.error !== undefined || result.status !== 0) {
    const reason = result.error?.message ?? result.stderr.trim().split("\n").at(-1) ?? `exit ${String(result.status)}`;
    throw new Error(`could not run the JavaScript ${what} with ${node.join(" ")}: ${reason}`);
  }
  return result.stdout;
}

export function observeJavaScript(node: readonly string[], sdk: string, ir: Ir, scenarios: readonly Scenario[]): Map<string, Observation> {
  const cases = scenarios.map((scenario) => {
    const operation = ir.operations.find((candidate) => candidate.name === scenario.call.op);
    const hasArgs = operation !== undefined && (operation.params.length > 0 || operation.body !== undefined);
    const hook = scenario.webhook;
    const verify = hook === undefined ? undefined : `verify${hook.name.charAt(0).toUpperCase()}${hook.name.slice(1)}Webhook`;
    // The types that tell the harness where models are, so it can encode and decode fields sent under other names.
    const resultType = operation === undefined ? undefined : operation.events ?? (scenario.call.all === true && operation.paginate !== undefined ? pagedItems(ir, operation).item : operation.returns);
    const payloadType = hook === undefined ? undefined : ir.webhooks?.find((candidate) => candidate.name === hook.name)?.payload;
    return { id: scenario.id, op: scenario.call.op, args: scenario.call.args, all: scenario.call.all ?? false, wait: scenario.call.wait ?? false, events: operation?.events !== undefined, resultType, bodyType: operation?.body, ...(hook === undefined ? {} : { payloadType }), multipart: operation?.body?.kind === "primitive" && operation.body.name === "multipart", hasArgs, config: scenario.config ?? {}, answers: answersOf(scenario), ...(hook === undefined ? {} : { webhook: { ...hook, verify, payloadType } }), ...(scenario.logic === undefined ? {} : { logic: scenario.logic }) };
  });
  const reported = parseLossless(runHarness(node, { mode: "scenarios", sdk, client: `${ir.name}Client`, cases }, "scenarios")) as (Observation & { readonly id: string })[];
  return new Map(reported.map(({ id, ...observation }) => [id, observation]));
}

/** Decodes and re-encodes every schema sample with the JavaScript SDK. */
export function roundTripJavaScript(node: readonly string[], sdk: string, samples: readonly SchemaSample[]): Map<string, CallOutcome> {
  const cases = samples.map(({ id, type, value }) => ({ id, type, value }));
  const reported = parseLossless(runHarness(node, { mode: "roundtrip", sdk, cases }, "schema round-trip")) as { id: string; outcome: CallOutcome }[];
  return new Map(reported.map((entry) => [entry.id, entry.outcome]));
}
