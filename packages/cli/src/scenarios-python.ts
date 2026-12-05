// Runs scenarios against the generated Python SDK: a stdlib harness serves each scenario and makes the call.

import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { snake } from "@sdkloom/gen-python";
import type { Ir, Operation, TypeNode } from "@sdkloom/ir";
import type { Observation, Scenario } from "./scenarios.ts";

const HARNESS = join(import.meta.dirname, "python", "scenario_harness.py");
const SCENARIO_TIMEOUT_MS = 5_000;
const RUN_TIMEOUT_MS = 120_000;

export const PYTHON = process.env["SDKLOOM_PYTHON"] ?? "python3";

/** Environment for every Python process sdkloom starts: no bytecode caches next to generated files. */
export function pythonEnv(extra: Readonly<Record<string, string>> = {}): Record<string, string | undefined> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "NODE_TEST_CONTEXT"));
  return { ...env, PYTHONDONTWRITEBYTECODE: "1", PYTHONIOENCODING: "utf-8", ...extra };
}

/** How the harness turns a scenario's JSON body into the typed value the Python client takes. */
function bodyDecoder(ir: Ir, node: TypeNode): readonly string[] | null {
  if (node.kind !== "ref") return null;
  const named = ir.types.find((candidate) => candidate.name === node.name);
  if (named?.type.kind === "union") return [`decode_${snake(node.name)}`];
  return named?.type.kind === "object" ? [node.name, "from_json"] : null;
}

function planCase(ir: Ir, scenario: Scenario, operation: Operation): Record<string, unknown> {
  const args = scenario.call.args;
  const named = operation.params.filter((param) => param.in !== "path" && param.name in args);
  return {
    id: scenario.id,
    client: `${ir.name}Client`,
    timeout_ms: SCENARIO_TIMEOUT_MS,
    config: Object.fromEntries(Object.entries(scenario.config ?? {}).map(([key, value]) => [snake(key), value])),
    method: snake(operation.name),
    positional: operation.params.filter((param) => param.in === "path").map((param) => args[param.name]),
    keywords: Object.fromEntries(named.map((param) => [snake(param.name), args[param.name]])),
    ...(operation.body === undefined ? {} : { body: { value: args["body"], decode: bodyDecoder(ir, operation.body) } }),
    respond: scenario.respond,
  };
}

export function observePython(root: string, outDir: string, module: string, ir: Ir, scenarios: readonly Scenario[]): Map<string, Observation> {
  const observations = new Map<string, Observation>();
  const runnable = scenarios.flatMap((scenario) => {
    const operation = ir.operations.find((candidate) => candidate.name === scenario.call.op);
    if (operation === undefined) {
      observations.set(scenario.id, { outcome: { ok: false, error: "UnknownOperation", message: scenario.call.op } });
      return [];
    }
    return [planCase(ir, scenario, operation)];
  });
  if (runnable.length === 0) return observations;

  const plan = JSON.stringify({ sdk: join(root, outDir), module, scenarios: runnable });
  const result = spawnSync(PYTHON, [HARNESS], { encoding: "utf8", input: plan, env: pythonEnv(), timeout: RUN_TIMEOUT_MS });
  if (result.error !== undefined || result.status !== 0) {
    const reason = result.error?.message ?? result.stderr.trim().split("\n").at(-1) ?? `exit ${String(result.status)}`;
    throw new Error(`could not run the Python scenarios with ${PYTHON}: ${reason}`);
  }
  const reported = JSON.parse(result.stdout) as (Observation & { readonly id: string })[];
  reported.forEach(({ id, ...observation }) => observations.set(id, observation));
  return observations;
}
