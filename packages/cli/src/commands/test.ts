// sdkloom test — builds, runs every scenario against every target, then runs the author's tests per language.

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderMatrix, type Outcome } from "@sdkloom/conformance";
import type { Ir } from "@sdkloom/ir";
import { buildInMemory, writeBuild, type TargetBuild } from "../build.ts";
import { apiCoverage, renderCoverage, type TestSource } from "../coverage.ts";
import { listFiles, toPosix, type Io } from "../io.ts";
import { className, compileJava, JAVA_RELEASE, javaSources, runJava } from "../java.ts";
import { loadProject } from "../project.ts";
import { judge, loadScenarios, sameJson, type CallOutcome, type LoadedScenario, type Observation, type Scenario } from "../scenarios.ts";
import { portabilityReport } from "../portability.ts";
import { installed, runtimesFor, spawnCommand, type InstalledRuntime, type Runtime, type RuntimeOptions } from "../runtimes.ts";
import { observeJavaScript, roundTripJavaScript, writeJavaScript } from "../scenarios-javascript.ts";
import { observeJava, roundTripJava } from "../scenarios-java.ts";
import { observePython, pythonEnv, roundTripPython } from "../scenarios-python.ts";
import { runTranspiledJava, runTranspiledPython } from "../transpiled-tests.ts";
import { schemaSamples, type SchemaSample } from "../schema.ts";
import { messageOf, reportBuilt } from "./build.ts";

/** Author tests live in <tests>/ for TypeScript, <tests>/python/ for Python and <tests>/java/ for Java. */
const PYTHON_TESTS = "python";
const JAVA_TESTS = "java";

/** Temporary directories of one `sdkloom test` run; the Java SDK is compiled and the JavaScript SDK written at most once. */
interface Workspace {
  readonly path: (name: string) => string;
  /** The Java SDK's classes; undefined (with the compiler output printed) when it does not compile. */
  readonly javaClasses: (target: TargetBuild) => string | undefined;
  /** The TypeScript SDK as plain JavaScript modules. */
  readonly javaScript: (target: TargetBuild) => string;
  readonly dispose: () => void;
}

function workspace(root: string, io: Io): Workspace {
  const dir = mkdtempSync(join(tmpdir(), "sdkloom-test-"));
  const compiled = new Map<string, boolean>();
  let written: string | undefined;
  return {
    path: (name) => join(dir, name),
    javaClasses: (target) => {
      const sdk = join(dir, `${target.name}-classes`);
      if (!compiled.has(target.name)) {
        const result = compileJava(javaSources(join(root, target.outDir, "src", "main", "java")), sdk, [], releaseOf(target));
        if (!result.ok) io.out(`the generated Java SDK (${target.name}) does not compile:\n${result.output.trimEnd()}`);
        compiled.set(target.name, result.ok);
      }
      return compiled.get(target.name) === true ? sdk : undefined;
    },
    javaScript: (target) => {
      written ??= writeJavaScript(target, join(dir, "js-sdk"));
      return written;
    },
    dispose: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function releaseOf(target: TargetBuild): string {
  return target.profile.strategies["release"] ?? JAVA_RELEASE;
}

/** One matrix column: a target on one runtime version. */
interface Column {
  readonly target: TargetBuild;
  readonly runtime: InstalledRuntime;
}

function columnsOf(targets: readonly TargetBuild[], options: RuntimeOptions): { columns: Column[]; runtimes: Runtime[] } {
  const runtimes = targets.flatMap((target) => runtimesFor(target.language, target.name, target.profile, options));
  const columns = targets.flatMap((target) => installed(runtimes.filter((runtime) => runtime.target === target.name)).map((runtime) => ({ target, runtime })));
  return { columns, runtimes };
}

function observe(root: string, column: Column, ir: Ir, scenarios: readonly Scenario[], ws: Workspace): Map<string, Observation> {
  const { target, runtime } = column;
  if (target.language === "typescript") return observeJavaScript(runtime.command, ws.javaScript(target), ir, scenarios);
  if (target.language === "python") return observePython(runtime.command, root, target.outDir, target.module ?? "", ir, scenarios);
  const classes = ws.javaClasses(target);
  return classes === undefined ? new Map() : observeJava(runtime.command, classes, ws.path(`harness-${releaseOf(target)}`), target.module ?? "", ir, scenarios, releaseOf(target));
}

function roundTrip(root: string, column: Column, samples: readonly SchemaSample[], ws: Workspace): Map<string, CallOutcome> {
  const { target, runtime } = column;
  if (target.language === "typescript") return roundTripJavaScript(runtime.command, ws.javaScript(target), samples);
  if (target.language === "python") return roundTripPython(runtime.command, root, target.outDir, target.module ?? "", samples);
  const classes = ws.javaClasses(target);
  return classes === undefined ? new Map() : roundTripJava(runtime.command, classes, ws.path(`schema-${releaseOf(target)}`), target.module ?? "", samples, releaseOf(target));
}

/** Runs one column, turning a harness that cannot start (an interpreter too old, say) into a problem for that column. */
function attempt<T>(column: Column, problems: string[], run: () => Map<string, T>): Map<string, T> {
  try {
    return run();
  } catch (error: unknown) {
    problems.push(`${column.runtime.label}: ${messageOf(error)}`);
    return new Map();
  }
}

function printMatrix(cases: readonly { readonly id: string; readonly name: string }[], columns: readonly string[], results: ReadonlyMap<string, Outcome>, io: Io): void {
  renderMatrix({ cases, languages: columns, results })
    .trimEnd()
    .split("\n")
    .forEach((line) => io.out(line));
}

/** Runs the scenarios on every column; returns whether all passed. */
function runScenarios(root: string, loaded: readonly LoadedScenario[], all: readonly Runtime[], columns: readonly Column[], ir: Ir, io: Io, ws: Workspace): boolean {
  if (loaded.length === 0) return true;
  const valid = loaded.flatMap((entry) => (entry.scenario === undefined ? [] : [entry.scenario]));
  const results = new Map<string, Outcome>();
  const problems: string[] = [];
  for (const entry of loaded.filter((item) => item.issues.length > 0)) {
    entry.issues.forEach((issue) => problems.push(`${entry.id}: ${issue}`));
    columns.forEach((column) => results.set(`${column.runtime.label}:${entry.id}`, "fail"));
  }
  for (const column of columns) {
    const observations = attempt(column, problems, () => observe(root, column, ir, valid, ws));
    for (const scenario of valid) {
      const observation = observations.get(scenario.id);
      const found = observation === undefined ? ["the harness reported nothing"] : judge(scenario, observation);
      found.forEach((problem) => problems.push(`${column.runtime.label} ${scenario.id}: ${problem}`));
      results.set(`${column.runtime.label}:${scenario.id}`, found.length === 0 ? "pass" : "fail");
    }
  }
  problems.forEach((line) => io.out(line));
  printMatrix(loaded, all.map((runtime) => runtime.label), results, io);
  return columns.every((column) => loaded.every((entry) => results.get(`${column.runtime.label}:${entry.id}`) === "pass"));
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
    const outcomes = attempt(column, problems, () => roundTrip(root, column, samples, ws));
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

function print(text: string, io: Io): void {
  text
    .split("\n")
    .filter((line) => line !== "")
    .forEach((line) => io.out(line));
}

function runTypeScriptTests(root: string, dir: string, io: Io): boolean {
  const files = listFiles(join(root, dir))
    .filter((path) => path.endsWith(".test.ts"))
    .map((path) => join(dir, path));
  if (files.length === 0) {
    io.out(`no TypeScript tests in ${dir}/`);
    return true;
  }
  // A test runner started from inside another test run must not report to the outer one.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "NODE_TEST_CONTEXT"));
  const result = spawnSync(process.execPath, ["--test", "--test-reporter=tap", ...files], { cwd: root, encoding: "utf8", env });
  print(`${result.stdout}${result.stderr}`, io);
  return result.status === 0;
}

function runPythonTests(root: string, dir: string, target: TargetBuild, runtimes: readonly InstalledRuntime[], io: Io): boolean {
  const testDir = join(dir, PYTHON_TESTS);
  if (!existsSync(join(root, testDir)) || !listFiles(join(root, testDir)).some((path) => /(^|\/)test_[^/]*\.py$/.test(path))) {
    io.out(`no Python tests in ${testDir}/`);
    return true;
  }
  return runtimes
    .map((runtime) => {
      io.out(`Python tests on ${runtime.label}`);
      const result = spawnCommand(runtime.command, ["-m", "unittest", "discover", "-s", testDir, "-t", testDir], {
        cwd: root,
        env: pythonEnv({ PYTHONPATH: join(root, target.outDir) }),
      });
      if (result.error !== undefined) {
        io.out(`could not run the Python tests with ${runtime.command.join(" ")}: ${result.error.message}`);
        return false;
      }
      print(`${result.stdout}${result.stderr}`, io);
      return result.status === 0;
    })
    .every(Boolean);
}

function runJavaTests(root: string, dir: string, target: TargetBuild, sdk: string, ws: Workspace, runtimes: readonly InstalledRuntime[], io: Io): boolean {
  const testDir = join(root, dir, JAVA_TESTS);
  const tests = listFiles(testDir).filter((path) => path.endsWith("Test.java"));
  if (tests.length === 0) {
    io.out(`no Java tests in ${toPosix(join(dir, JAVA_TESTS))}/`);
    return true;
  }
  const compiled = compileJava(javaSources(testDir), ws.path("tests"), [sdk]);
  if (!compiled.ok) {
    print(compiled.output, io);
    return false;
  }
  return runtimes
    .map((runtime) => {
      io.out(`Java tests on ${runtime.label}`);
      const run = runJava([sdk, ws.path("tests")], `${target.module ?? ""}.runtime.TestRunner`, tests.map(className), undefined, runtime.command);
      print(run.output, io);
      return run.ok;
    })
    .every(Boolean);
}

/**
 * Author tests run on the default packages. A Python variant also runs the tests transpiled from TypeScript (its
 * generated code differs); a Java variant differs only in its transport, which scenarios cover, and Java test code
 * needs Java 11.
 */
function runAuthorTests(root: string, dir: string, target: TargetBuild, ir: Ir, runtimes: readonly Runtime[], ws: Workspace, io: Io): boolean {
  const mine = runtimes.filter((runtime) => runtime.target === target.name);
  if (target.name !== target.language) {
    if (target.language === "python") return runTranspiledPython(root, dir, ir, target, ws.path(target.name), mine, io);
    io.out(`${target.name}: author tests run on the default package; scenarios and round-trips ran on ${target.name}`);
    return true;
  }
  if (target.language === "typescript") return runTypeScriptTests(root, dir, io);
  if (target.language === "python") {
    const native = runPythonTests(root, dir, target, installed(mine), io);
    return runTranspiledPython(root, dir, ir, target, ws.path("python"), mine, io) && native;
  }
  const sdk = ws.javaClasses(target);
  if (sdk === undefined) return false;
  const native = runJavaTests(root, dir, target, sdk, ws, installed(mine), io);
  return runTranspiledJava(root, dir, ir, target, { sdk, compile: () => true }, ws.path("java"), mine, io) && native;
}

/** Every author test file, in any language, for the API coverage report. */
function testSources(root: string, dir: string): TestSource[] {
  return listFiles(join(root, dir))
    .filter((path) => path.endsWith(".test.ts") || /(^|\/)test_[^/]*\.py$/.test(path) || path.endsWith("Test.java"))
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
  const ws = workspace(io.cwd, io);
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
    const testsPassed = result.targets.map((target) => runAuthorTests(io.cwd, options.testsDir, target, result.ir, runtimes, ws, io));
    if (options.full) renderCoverage(apiCoverage(result.ir, scenarios, testSources(io.cwd, options.testsDir))).forEach((line) => io.out(line));
    return complete && scenariosPassed && schemaPassed && testsPassed.every(Boolean);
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
