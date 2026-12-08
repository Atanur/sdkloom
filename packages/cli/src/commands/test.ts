// sdkloom test — builds, runs every scenario against every target, then runs the author's tests per language.

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { renderMatrix, type Outcome } from "@sdkloom/conformance";
import type { Ir } from "@sdkloom/ir";
import { buildInMemory, writeBuild } from "../build.ts";
import { apiCoverage, renderCoverage, type TestSource } from "../coverage.ts";
import { listFiles, type Io, type SkippedTest } from "../io.ts";
import { LANGUAGE_MODULES, languageModule } from "../languages/index.ts";
import type { TargetBuild } from "../kits.ts";
import { evaluateGate, loadGatePolicy, renderGateJson, renderGateSummary, type GateObservation } from "../gate.ts";
import type { Workspace } from "../languages/types.ts";
import { loadProject } from "../project.ts";
import { loadScenarios, sameJson, type CallOutcome, type LoadedScenario } from "../scenarios.ts";
import { portabilityReport } from "../portability.ts";
import type { Runtime } from "../runtimes.ts";
import { attempt, columnsOf, context, labelOf, observeScenarios, workspace, type Column } from "../scenario-columns.ts";
import { schemaSamples, type SchemaSample } from "../schema.ts";
import { reportSkips } from "../transpiled-tests.ts";
import { messageOf, reportBuilt } from "./build.ts";
import { stringifyLossless } from "@sdkloom/codegen";


function printMatrix(cases: readonly { readonly id: string; readonly name: string }[], columns: readonly string[], results: ReadonlyMap<string, Outcome>, io: Io): void {
  renderMatrix({ cases, languages: columns, results })
    .trimEnd()
    .split("\n")
    .forEach((line) => io.out(line));
}

/** The outcome of every cell of a matrix ("<column label>:<id>" → outcome), and whether all passed. */
interface Cells {
  readonly passed: boolean;
  readonly results: ReadonlyMap<string, Outcome>;
}

/**
 * Runs the scenarios on every column; returns each cell's outcome and whether all passed. A scenario with a layer the
 * column's harness cannot report (the decoded result, outside TypeScript) is n/a there when everything else passes: it
 * fails the run only with `strict`.
 */
function runScenarios(root: string, loaded: readonly LoadedScenario[], all: readonly Runtime[], columns: readonly Column[], ir: Ir, io: Io, ws: Workspace, strict: boolean): Cells {
  if (loaded.length === 0) return { passed: true, results: new Map() };
  const { results, problems, columns: everyColumn } = observeScenarios(root, loaded, columns, ir, io, ws);
  problems.forEach((line) => io.out(line));
  const asyncTargets = new Set(columns.filter((column) => column.target.async === true).map((column) => column.target.name));
  printMatrix(loaded, all.flatMap((runtime) => (asyncTargets.has(runtime.target) ? [labelOf(runtime), labelOf(runtime, "async")] : [labelOf(runtime)])), results, io);
  const accepted: readonly (Outcome | undefined)[] = strict ? ["pass"] : ["pass", "n/a"];
  return { passed: everyColumn.every((column) => loaded.every((entry) => accepted.includes(results.get(`${labelOf(column.runtime, column.mode)}:${entry.id}`)))), results };
}

function roundTripProblem(sample: SchemaSample, outcome: CallOutcome | undefined): string | undefined {
  if (outcome === undefined) return "the SDK reported nothing";
  if (!outcome.ok) return `${outcome.error}: ${outcome.message}`;
  return sameJson(outcome.value, sample.value) ? undefined : `expected ${stringifyLossless(sample.value)}, got ${stringifyLossless(outcome.value)}`;
}

/** Every model and union sample must decode and re-encode unchanged on every column. */
function runSchemaRoundTrip(root: string, all: readonly Runtime[], columns: readonly Column[], samples: readonly SchemaSample[], ir: Ir, io: Io, ws: Workspace): Cells {
  if (samples.length === 0) return { passed: true, results: new Map() };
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
  return { passed: [...results.values()].every((outcome) => outcome === "pass"), results };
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

/** Author test files that apply to a target: its language's own tests, and the TypeScript tests transpiled into it. */
function authorTestFiles(target: TargetBuild, sources: readonly TestSource[]): number {
  const native = languageModule(target.language).testFile;
  return sources.filter((source) => native.test(source.file) || source.file.endsWith(".test.ts")).length;
}

/**
 * One stderr line for every scenario or schema sample that failed on a runtime version and for every target whose author
 * tests failed, so a failure names its target without a search through the matrices (and, in a workspace, its SDK).
 */
function failureLines(cells: readonly Cells[], targets: readonly { readonly name: string; readonly passed: boolean | undefined }[]): string[] {
  const cellLines = cells.flatMap(({ results }) =>
    [...results].filter(([, outcome]) => outcome === "fail").map(([key]) => `${key.slice(0, key.lastIndexOf(":"))}: ${key.slice(key.lastIndexOf(":") + 1)} failed`),
  );
  return [...cellLines, ...targets.filter((target) => target.passed === false).map((target) => `${target.name}: author tests failed`)];
}

/** What one suite run found, for the release gate. */
export interface SuiteRun {
  readonly passed: boolean;
  readonly observed: GateObservation;
}

/** Builds and writes the SDK, then runs scenarios and tests from the given directories on every runtime version. */
export async function runSuite(io: Io, options: SuiteOptions): Promise<boolean> {
  return (await runSuiteObserved(io, options)).passed;
}

/** runSuite, and what it observed: every runtime, scenario cell, author test result and skipped test. */
export async function runSuiteObserved(io: Io, options: SuiteOptions): Promise<SuiteRun> {
  const ws = workspace();
  try {
    const project = await loadProject(io.cwd, io.config);
    const result = buildInMemory(project);
    writeBuild(io.cwd, result);
    reportBuilt(result, io);

    const { columns, runtimes } = columnsOf(result.targets, options.container === true ? { container: { projectRoot: io.cwd } } : {});
    const complete = reportMissing(runtimes, options.strict ?? false, io);
    const scenarios = loadScenarios(io.cwd, options.scenariosDir);
    const scenarioCells = runScenarios(io.cwd, scenarios, runtimes, columns, result.ir, io, ws, options.strict ?? false);
    const samples = options.full ? schemaSamples(result.ir) : [];
    const schemaCells = options.full ? runSchemaRoundTrip(io.cwd, runtimes, columns, samples, result.ir, io, ws) : { passed: true, results: new Map<string, Outcome>() };
    // Informational: Node.js-only APIs keep the TypeScript SDK out of browsers and edge workers.
    if (options.full) result.targets.filter((target) => target.language === "typescript").forEach((target) => portabilityReport(target.files).forEach((line) => io.out(line)));
    const skipped: SkippedTest[] = [];
    const testIo: Io = { ...io, onSkip: (skip) => skipped.push(skip) };
    const testsPassed = result.targets.map((target) =>
      languageModule(target.language).authorTests({ root: io.cwd, dir: options.testsDir, ir: result.ir, target, runtimes: runtimes.filter((runtime) => runtime.target === target.name), ws, io: testIo }),
    );
    const sources = testSources(io.cwd, options.testsDir);
    if (options.full) renderCoverage(apiCoverage(result.ir, scenarios, sources)).forEach((line) => io.out(line));
    const transpiled = reportSkips(skipped, options.strict ?? false, io);
    failureLines([scenarioCells, schemaCells], result.targets.map((target, index) => ({ name: target.name, passed: testsPassed[index] }))).forEach((line) => io.err(line));
    const observed: GateObservation = {
      targets: result.targets.map((target, index) => ({
        name: target.name,
        language: target.language,
        async: target.async === true,
        runtimes: runtimes.filter((runtime) => runtime.target === target.name).map((runtime) => ({ label: runtime.label, installed: runtime.command !== undefined })),
        authorTestFiles: authorTestFiles(target, sources),
        authorTestsPassed: testsPassed[index],
      })),
      scenarios: scenarios.map((entry) => entry.id),
      schemaSamples: samples.map((sample) => sample.id),
      scenarioResults: scenarioCells.results,
      schemaResults: schemaCells.results,
      skippedTests: skipped,
    };
    return { passed: complete && scenarioCells.passed && schemaCells.passed && testsPassed.every(Boolean) && transpiled, observed };
  } finally {
    ws.dispose();
  }
}

export interface GateOptions {
  /** The policy file, relative to the project. */
  readonly policy: string;
  /** Print the report as one JSON document on stdout; the run's own output goes to stderr. */
  readonly json: boolean;
}

/** `sdkloom test --gate`: runs the suite, then holds the run to the policy; the exit code is 1 on any violation. */
async function gatedTest(io: Io, gate: GateOptions, strict: boolean, container: boolean): Promise<number> {
  // The policy is read first: a missing or invalid file fails before anything runs.
  const policy = loadGatePolicy(resolve(io.cwd, gate.policy), gate.policy);
  const project = await loadProject(io.cwd, io.config);
  const progress: Io = gate.json ? { ...io, out: io.err } : io;
  const { passed, observed } = await runSuiteObserved(progress, { scenariosDir: project.config.scenarios ?? "scenarios", testsDir: project.config.tests ?? "tests", full: true, strict, container });
  const report = evaluateGate(policy, observed);
  if (gate.json) io.out(renderGateJson(report));
  else renderGateSummary(report).forEach((line, index) => (index === 0 || report.ok ? io.out(line) : io.err(line)));
  return passed && report.ok ? 0 : 1;
}

export async function testCommand(io: Io, strict = false, container = false, gate?: GateOptions): Promise<number> {
  try {
    if (gate !== undefined) return await gatedTest(io, gate, strict, container);
    const project = await loadProject(io.cwd, io.config);
    const passed = await runSuite(io, { scenariosDir: project.config.scenarios ?? "scenarios", testsDir: project.config.tests ?? "tests", full: true, strict, container });
    return passed ? 0 : 1;
  } catch (error: unknown) {
    io.err(messageOf(error));
    return 1;
  }
}
