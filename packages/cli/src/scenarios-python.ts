// Runs scenarios against the generated Python SDK: a stdlib harness serves each scenario and makes the call.

import { spawnCommand } from "./runtimes.ts";
import { join } from "node:path";
import { snake } from "@sdkloom/gen-python";
import type { Ir, Operation, TypeNode } from "@sdkloom/ir";
import type { SchemaSample } from "./schema.ts";
import { answersOf, type CallOutcome, type Observation, type Scenario } from "./scenarios.ts";
import { parseLossless, stringifyLossless } from "@sdkloom/codegen";

const HARNESS = join(import.meta.dirname, "python", "scenario_harness.py");
const ROUND_TRIP = join(import.meta.dirname, "python", "schema_roundtrip.py");
const SCENARIO_TIMEOUT_MS = 5_000;
const RUN_TIMEOUT_MS = 120_000;

/** The interpreter used when a kit names no versions to test. */
export const PYTHON = process.env["SDKLOOM_PYTHON"] ?? "python3";

/** Environment for every Python process sdkloom starts: no bytecode caches next to generated files. */
export function pythonEnv(extra: Readonly<Record<string, string>> = {}): Record<string, string | undefined> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "NODE_TEST_CONTEXT"));
  return { ...env, PYTHONDONTWRITEBYTECODE: "1", PYTHONIOENCODING: "utf-8", ...extra };
}

/** How the harness turns a scenario's JSON body into the typed value the Python client takes. */
function bodyDecoder(ir: Ir, node: TypeNode): readonly string[] | null {
  // A multipart body is described as parts; the harness builds the MultipartForm.
  if (node.kind === "primitive" && node.name === "multipart") return ["$multipart"];
  if (node.kind !== "ref") return null;
  const named = ir.types.find((candidate) => candidate.name === node.name);
  if (named?.type.kind === "union") return [`decode_${snake(node.name)}`];
  return named?.type.kind === "object" ? [node.name, "from_json"] : null;
}

function planCase(ir: Ir, scenario: Scenario, operation: Operation, asynchronous: boolean): Record<string, unknown> {
  const args = scenario.call.args;
  const named = operation.params.filter((param) => param.in !== "path" && param.name in args);
  // timeoutMs is the client's timeout (the harness default otherwise), not a middleware setting; retry and maxRedirects are client options.
  const { timeoutMs, ...settings } = scenario.config ?? {};
  return {
    id: scenario.id,
    client: `${asynchronous ? "Async" : ""}${ir.name}Client`,
    ...(asynchronous ? { async: true } : {}),
    timeout_ms: typeof timeoutMs === "number" ? timeoutMs : SCENARIO_TIMEOUT_MS,
    config: Object.fromEntries(Object.entries(settings).map(([key, value]) => [snake(key), value])),
    method: snake(operation.name),
    positional: operation.params.filter((param) => param.in === "path").map((param) => args[param.name]),
    keywords: Object.fromEntries(named.map((param) => [snake(param.name), args[param.name]])),
    ...(operation.body === undefined ? {} : { body: { value: args["body"], decode: bodyDecoder(ir, operation.body) } }),
    answers: answersOf(scenario),
    all: scenario.call.all ?? false,
    wait: scenario.call.wait ?? false,
    events: operation.events !== undefined,
  };
}

function runPython(python: readonly string[], script: string, plan: unknown, what: string): string {
  const result = spawnCommand(python, [script], { input: stringifyLossless(plan), env: pythonEnv(), timeout: RUN_TIMEOUT_MS });
  if (result.error !== undefined || result.status !== 0) {
    const reason = result.error?.message ?? result.stderr.trim().split("\n").at(-1) ?? `exit ${String(result.status)}`;
    throw new Error(`could not run the Python ${what} with ${python.join(" ")}: ${reason}`);
  }
  return result.stdout;
}

/** Decodes and re-encodes every schema sample with the generated Python SDK. */
export function roundTripPython(python: readonly string[], root: string, outDir: string, module: string, samples: readonly SchemaSample[]): Map<string, CallOutcome> {
  const cases = samples.map((sample) => ({ id: sample.id, type: sample.type, union: sample.union, snake: snake(sample.type), value: sample.value }));
  const reported = parseLossless(runPython(python, ROUND_TRIP, { sdk: join(root, outDir), module, cases }, "schema round-trip")) as { id: string; outcome: CallOutcome }[];
  return new Map(reported.map((entry) => [entry.id, entry.outcome]));
}

/** asynchronous: call the async client (Async<Name>Client) instead of the blocking one. */
export function observePython(python: readonly string[], root: string, outDir: string, module: string, ir: Ir, scenarios: readonly Scenario[], asynchronous = false): Map<string, Observation> {
  const observations = new Map<string, Observation>();
  const runnable = scenarios.flatMap((scenario) => {
    const hook = scenario.webhook;
    // A webhook case calls the SDK's verify_<name>_webhook instead of an operation.
    if (hook !== undefined) return [{ id: scenario.id, webhook: { ...hook, verify: `verify_${snake(hook.name)}_webhook` } }];
    // A logic case calls the SDK's logic function with its inputs as keyword arguments.
    const logic = scenario.logic;
    if (logic !== undefined) return [{ id: scenario.id, logic: { name: snake(logic.name), args: Object.fromEntries(Object.entries(logic.args).map(([name, value]) => [snake(name), value])) } }];
    const operation = ir.operations.find((candidate) => candidate.name === scenario.call.op);
    if (operation === undefined) {
      observations.set(scenario.id, { outcome: { ok: false, error: "UnknownOperation", message: scenario.call.op } });
      return [];
    }
    return [planCase(ir, scenario, operation, asynchronous)];
  });
  if (runnable.length === 0) return observations;

  const reported = parseLossless(runPython(python, HARNESS, { sdk: join(root, outDir), module, scenarios: runnable }, "scenarios")) as (Observation & { readonly id: string })[];
  reported.forEach(({ id, ...observation }) => observations.set(id, observation));
  return observations;
}
