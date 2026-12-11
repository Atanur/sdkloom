// Runs scenarios against the generated Java SDK: a JDK-only harness reaches the SDK through reflection.

import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { camel, logicClass, paramsClass, webhookMethod, webhooksClass } from "@sdkloom/gen-java";
import type { Ir, Operation } from "@sdkloom/ir";
import { compileJava, runJava, type JavaResult } from "./java.ts";
import { answersOf, type CallOutcome, type Observation, type Scenario } from "./scenarios.ts";
import type { SchemaSample } from "./schema.ts";
import { parseLossless, stringifyLossless } from "@sdkloom/codegen";

const HARNESS = join(import.meta.dirname, "java", "ScenarioHarness.java");
const ROUND_TRIP = join(import.meta.dirname, "java", "SchemaRoundTrip.java");
const SCENARIO_TIMEOUT_MS = 5_000;

/** The harness is compiled once per run, then started with every JDK under test. */
function compileOnce(source: string, classes: string, sdkClasses: string, release: string): JavaResult {
  const compiledClass = join(classes, basename(source).replace(/\.java$/, ".class"));
  return existsSync(compiledClass) ? { ok: true, output: "" } : compileJava([source], classes, [sdkClasses], release);
}

function planCase(scenario: Scenario, operation: Operation, pkg: string): Record<string, unknown> {
  const args = scenario.call.args;
  const named = operation.params.filter((param) => param.in !== "path");
  const given = named.filter((param) => param.name in args);

  const needsParams = given.length > 0 || named.some((param) => !param.optional);
  return {
    id: scenario.id,
    // config.timeoutMs, 5000 ms without it: every harness gives the client the same call timeout.
    timeoutMs: typeof scenario.config?.["timeoutMs"] === "number" ? scenario.config["timeoutMs"] : SCENARIO_TIMEOUT_MS,
    config: Object.fromEntries(Object.entries(scenario.config ?? {}).map(([key, value]) => [camel(key), value])),
    positional: operation.params.filter((param) => param.in === "path").map((param) => args[param.name]),
    ...(operation.body === undefined ? {} : { body: args["body"] }),
    ...(needsParams ? { params: { class: `${pkg}.${paramsClass(operation)}`, values: Object.fromEntries(given.map((param) => [camel(param.name), args[param.name]])) } } : {}),
    method: scenario.call.all === true ? `${camel(operation.name)}All` : scenario.call.wait === true ? `${camel(operation.name)}AndWait` : camel(operation.name),
    all: scenario.call.all ?? false,
    events: operation.events !== undefined,
    answers: answersOf(scenario),
  };
}

/** Compiles the harness against the compiled SDK classes and runs every scenario in one JVM. */
export function observeJava(java: readonly string[], sdkClasses: string, harnessClasses: string, pkg: string, ir: Ir, scenarios: readonly Scenario[], release: string): Map<string, Observation> {
  const observations = new Map<string, Observation>();
  const runnable = scenarios.flatMap((scenario) => {
    const hook = scenario.webhook;
    // A webhook case calls the SDK's <Name>Webhooks.verify<Hook> instead of an operation.
    if (hook !== undefined) return [{ id: scenario.id, webhook: { ...hook, class: `${pkg}.${webhooksClass(ir)}`, verify: webhookMethod(hook.name) } }];
    // A logic case calls <Name>Logic.<name> with the inputs in declared order.
    const logic = scenario.logic;
    if (logic !== undefined) {
      const inputs = ir.logic?.find((candidate) => candidate.name === logic.name)?.input ?? [];
      return [{ id: scenario.id, logic: { class: `${pkg}.${logicClass(ir)}`, method: logic.name, args: inputs.map((field) => logic.args[field.name] ?? null) } }];
    }
    const operation = ir.operations.find((candidate) => candidate.name === scenario.call.op);
    if (operation === undefined) {
      observations.set(scenario.id, { outcome: { ok: false, error: "UnknownOperation", message: scenario.call.op } });
      return [];
    }
    return [planCase(scenario, operation, pkg)];
  });
  if (runnable.length === 0) return observations;

  const compiled = compileOnce(HARNESS, harnessClasses, sdkClasses, release);
  if (!compiled.ok) throw new Error(`could not compile the Java scenario harness:\n${compiled.output}`);
  const plan = stringifyLossless({ client: `${pkg}.${ir.name}Client`, scenarios: runnable });
  const run = runJava([sdkClasses, harnessClasses], "ScenarioHarness", [`${pkg}.runtime.Json`], plan, java);
  if (!run.ok) throw new Error(`could not run the Java scenarios:\n${run.output}`);
  const reported = parseLossless(run.stdout) as (Observation & { readonly id: string })[];
  reported.forEach(({ id, ...observation }) => observations.set(id, observation));
  return observations;
}

/** Decodes and re-encodes every schema sample with the compiled Java SDK. */
export function roundTripJava(java: readonly string[], sdkClasses: string, toolClasses: string, pkg: string, samples: readonly SchemaSample[], release: string): Map<string, CallOutcome> {
  const compiled = compileOnce(ROUND_TRIP, toolClasses, sdkClasses, release);
  if (!compiled.ok) throw new Error(`could not compile the Java schema round-trip:\n${compiled.output}`);
  const plan = stringifyLossless({ package: pkg, cases: samples.map(({ id, type, union, value }) => ({ id, type, union, value })) });
  const run = runJava([sdkClasses, toolClasses], "SchemaRoundTrip", [`${pkg}.runtime.Json`], plan, java);
  if (!run.ok) throw new Error(`could not run the Java schema round-trip:\n${run.output}`);
  const reported = parseLossless(run.stdout) as { id: string; outcome: CallOutcome }[];
  return new Map(reported.map((entry) => [entry.id, entry.outcome]));
}
