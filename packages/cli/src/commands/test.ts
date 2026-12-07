// sdkloom test — builds, runs every scenario against every target, then runs the author's tests per language.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderMatrix, type Outcome } from "@sdkloom/conformance";
import type { Ir } from "@sdkloom/ir";
import { buildInMemory, writeBuild } from "../build.ts";
import { apiCoverage, renderCoverage, type TestSource } from "../coverage.ts";
import { listFiles, type Io, type SkippedTest } from "../io.ts";
import { LANGUAGE_MODULES, languageModule } from "../languages/index.ts";
import type { Workspace } from "../languages/types.ts";
import { loadProject } from "../project.ts";
import { loadScenarios, sameJson, type CallOutcome, type LoadedScenario } from "../scenarios.ts";
import { portabilityReport } from "../portability.ts";
import type { Runtime } from "../runtimes.ts";
import { attempt, columnsOf, context, labelOf, observeScenarios, workspace, type Column } from "../scenario-columns.ts";
import { schemaSamples, type SchemaSample } from "../schema.ts";
import { reportSkips } from "../transpiled-tests.ts";
import { messageOf, reportBuilt } from "./build.ts";


function printMatrix(cases: readonly { readonly id: string; readonly name: string }[], columns: readonly string[], results: ReadonlyMap<string, Outcome>, io: Io): void {
  renderMatrix({ cases, languages: columns, results })
    .trimEnd()
    .split("\n")
    .forEach((line) => io.out(line));
}

/** Runs the scenarios on every column; returns whether all passed. */
function runScenarios(root: string, loaded: readonly LoadedScenario[], all: readonly Runtime[], columns: readonly Column[], ir: Ir, io: Io, ws: Workspace): boolean {
  if (loaded.length === 0) return true;
  const { results, problems, columns: everyColumn } = observeScenarios(root, loaded, columns, ir, io, ws);
  problems.forEach((line) => io.out(line));
  const asyncTargets = new Set(columns.filter((column) => column.target.async === true).map((column) => column.target.name));
  printMatrix(loaded, all.flatMap((runtime) => (asyncTargets.has(runtime.target) ? [labelOf(runtime), labelOf(runtime, "async")] : [labelOf(runtime)])), results, io);
  return everyColumn.every((column) => loaded.every((entry) => results.get(`${labelOf(column.runtime, column.mode)}:${entry.id}`) === "pass"));
}

function roundTripProblem(sample: SchemaSample, outcome: CallOutcome | undefined): string | undefined {
  if (outcome === undefined) return "the SDK reported nothing";
  if (!outcome.ok) return `${outcome.error}: ${outcome.message}`;
  return sameJson(outcome.value, sample.value) ? undefined : `expected ${JSON.stringify(sample.value)}, got ${JSON.stringify(outcome.value)}`;
}

/** Every model and union sample must decode and re-encode unchanged on every column; returns whether all did. */
function runSchemaRoundTrip(root: string, all: readonly Runtime[], columns: readonly Column[], ir: Ir, io: Io, ws: Workspace): boolean {
  const samples = schemaSamples(ir);
  if (samples.length === 0) return true;
  const results = new Map<string, Outcome>();
  const problems: string[] = [];
  for (const column of columns) {
    const outcomes = attempt(column, problems, () => languageModule(column.target.language).roundTrip(context(root, column, ir, ws, io), samples));
    for (const sample of samples) {
      const problem = roundTripProblem(sample, outcomes.get(sample.id));
      if (problem !== undefined) problems.push(`${column.runtime.label} schema ${sample.id}: ${problem}`);
      results.set(`${column.runtime.label}:${sample.id}`, problem === undefined ? "pass" : "fail");
    }
  }
  problems.forEach((line) => io.out(line));
  io.out("schema round-trip");
  printMatrix(samples.map(({ id }) => ({ id, name: id })), all.map((runtime) => runtime.label), results, io);
  return [...results.values()].every((outcome) => outcome === "pass");
}

/** Every author test file, in any language, for the API coverage report. */
function testSources(root: string, dir: string): TestSource[] {
  return listFiles(join(root, dir))
    .filter((path) => LANGUAGE_MODULES.some((module) => module.testFile.test(path)))
    .map((path) => ({ file: `${dir}/${path}`, text: readFileSync(join(root, dir, path), "utf8") }));
}

export interface SuiteOptions {
  readonly scenariosDir: string;
  readonly testsDir: string;
  /** Also check schema round-trips and report API coverage (the regular `sdkloom test`). */
  readonly full: boolean;
  /** Fail when a runtime version under test is not installed. */
  readonly strict?: boolean;
  /** Run versions that are not installed in their official container image. */
  readonly container?: boolean;
}

/** Says which runtime versions run in containers and which are missing; returns whether that is acceptable. */
function reportMissing(runtimes: readonly Runtime[], strict: boolean, io: Io): boolean {
  runtimes.filter((runtime) => runtime.image !== undefined).forEach((runtime) => io.out(`${runtime.label} runs in ${runtime.image ?? ""}`));
  const missing = runtimes.filter((runtime) => runtime.command === undefined);
  missing.forEach((runtime) => io.out(`${runtime.label} not run: not installed; ${runtime.hint}`));
  return !strict || missing.length === 0;
}

/** Builds and writes the SDK, then runs scenarios and tests from the given directories on every runtime version. */
export async function runSuite(io: Io, options: SuiteOptions): Promise<boolean> {
  const ws = workspace();
  try {
    const project = await loadProject(io.cwd);
    const result = buildInMemory(project);
    writeBuild(io.cwd, result);
    reportBuilt(result, io);

    const { columns, runtimes } = columnsOf(result.targets, options.container === true ? { container: { projectRoot: io.cwd } } : {});
    const complete = reportMissing(runtimes, options.strict ?? false, io);
    const scenarios = loadScenarios(io.cwd, options.scenariosDir);
    const scenariosPassed = runScenarios(io.cwd, scenarios, runtimes, columns, result.ir, io, ws);
    const schemaPassed = options.full ? runSchemaRoundTrip(io.cwd, runtimes, columns, result.ir, io, ws) : true;
    // Informational: Node.js-only APIs keep the TypeScript SDK out of browsers and edge workers.
    if (options.full) result.targets.filter((target) => target.language === "typescript").forEach((target) => portabilityReport(target.files).forEach((line) => io.out(line)));
    const skipped: SkippedTest[] = [];
    const testIo: Io = { ...io, onSkip: (skip) => skipped.push(skip) };
    const testsPassed = result.targets.map((target) =>
      languageModule(target.language).authorTests({ root: io.cwd, dir: options.testsDir, ir: result.ir, target, runtimes: runtimes.filter((runtime) => runtime.target === target.name), ws, io: testIo }),
    );
    if (options.full) renderCoverage(apiCoverage(result.ir, scenarios, testSources(io.cwd, options.testsDir))).forEach((line) => io.out(line));
    const transpiled = reportSkips(skipped, options.strict ?? false, io);
    return complete && scenariosPassed && schemaPassed && testsPassed.every(Boolean) && transpiled;
  } finally {
    ws.dispose();
  }
}

export async function testCommand(io: Io, strict = false, container = false): Promise<number> {
  try {
    const project = await loadProject(io.cwd);
    const passed = await runSuite(io, { scenariosDir: project.config.scenarios ?? "scenarios", testsDir: project.config.tests ?? "tests", full: true, strict, container });
    return passed ? 0 : 1;
  } catch (error: unknown) {
    io.err(messageOf(error));
    return 1;
  }
}
