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
import { className, compileJava, javaSources, runJava } from "../java.ts";
import { loadProject } from "../project.ts";
import { judge, loadScenarios, sameJson, type CallOutcome, type LoadedScenario, type Observation, type Scenario } from "../scenarios.ts";
import { observeJava, roundTripJava } from "../scenarios-java.ts";
import { observePython, PYTHON, pythonEnv, roundTripPython } from "../scenarios-python.ts";
import { observeTypeScript, roundTripTypeScript } from "../scenarios-typescript.ts";
import { runTranspiledJava, runTranspiledPython } from "../transpiled-tests.ts";
import { schemaSamples, type SchemaSample } from "../schema.ts";
import { messageOf, reportBuilt } from "./build.ts";

/** Author tests live in <tests>/ for TypeScript, <tests>/python/ for Python and <tests>/java/ for Java. */
const PYTHON_TESTS = "python";
const JAVA_TESTS = "java";

/** Temporary class directories of one `sdkloom test` run; the generated Java SDK is compiled at most once. */
interface JavaWorkspace {
  readonly sdk: string;
  readonly path: (name: string) => string;
  /** False (with the compiler output printed) when the generated SDK does not compile. */
  readonly compile: () => boolean;
  readonly dispose: () => void;
}

function javaWorkspace(root: string, target: TargetBuild, io: Io): JavaWorkspace {
  const dir = mkdtempSync(join(tmpdir(), "sdkloom-java-"));
  const sdk = join(dir, "sdk");
  let compiled: boolean | undefined;
  return {
    sdk,
    path: (name) => join(dir, name),
    compile: () => {
      if (compiled === undefined) {
        const result = compileJava(javaSources(join(root, target.outDir, "src", "main", "java")), sdk);
        if (!result.ok) io.out(`the generated Java SDK does not compile:\n${result.output.trimEnd()}`);
        compiled = result.ok;
      }
      return compiled;
    },
    dispose: () => rmSync(dir, { recursive: true, force: true }),
  };
}

async function observe(root: string, target: TargetBuild, ir: Ir, scenarios: readonly Scenario[], java: JavaWorkspace | undefined): Promise<Map<string, Observation>> {
  if (target.language === "typescript") return observeTypeScript(root, target.outDir, ir, scenarios);
  if (target.language === "python") return observePython(root, target.outDir, target.module ?? "", ir, scenarios);
  if (java === undefined || !java.compile()) return new Map();
  return observeJava(java.sdk, java.path("harness"), target.module ?? "", ir, scenarios);
}

/** Runs the scenarios for every target; returns whether all passed. */
async function runScenarios(root: string, loaded: readonly LoadedScenario[], targets: readonly TargetBuild[], ir: Ir, io: Io, java: JavaWorkspace | undefined): Promise<boolean> {
  if (loaded.length === 0) return true;
  const valid = loaded.flatMap((entry) => (entry.scenario === undefined ? [] : [entry.scenario]));
  const results = new Map<string, Outcome>();
  const problems: string[] = [];
  for (const entry of loaded.filter((item) => item.issues.length > 0)) {
    entry.issues.forEach((issue) => problems.push(`${entry.id}: ${issue}`));
    targets.forEach((target) => results.set(`${target.language}:${entry.id}`, "fail"));
  }
  const multi = targets.length > 1;
  for (const target of targets) {
    const observations = await observe(root, target, ir, valid, java);
    for (const scenario of valid) {
      const observation = observations.get(scenario.id);
      const found = observation === undefined ? ["the harness reported nothing"] : judge(scenario, observation);
      found.forEach((problem) => problems.push(`${multi ? `${target.language} ` : ""}${scenario.id}: ${problem}`));
      results.set(`${target.language}:${scenario.id}`, found.length === 0 ? "pass" : "fail");
    }
  }
  problems.forEach((line) => io.out(line));
  renderMatrix({ cases: loaded.map(({ id, name }) => ({ id, name })), languages: targets.map((target) => target.language), results })
    .trimEnd()
    .split("\n")
    .forEach((line) => io.out(line));
  return [...results.values()].every((outcome) => outcome === "pass");
}

async function roundTrip(root: string, target: TargetBuild, samples: readonly SchemaSample[], java: JavaWorkspace | undefined): Promise<Map<string, CallOutcome>> {
  if (target.language === "typescript") return roundTripTypeScript(root, target.outDir, samples);
  if (target.language === "python") return roundTripPython(root, target.outDir, target.module ?? "", samples);
  if (java === undefined || !java.compile()) return new Map();
  return roundTripJava(java.sdk, java.path("schema"), target.module ?? "", samples);
}

function roundTripProblem(sample: SchemaSample, outcome: CallOutcome | undefined): string | undefined {
  if (outcome === undefined) return "the SDK reported nothing";
  if (!outcome.ok) return `${outcome.error}: ${outcome.message}`;
  return sameJson(outcome.value, sample.value) ? undefined : `expected ${JSON.stringify(sample.value)}, got ${JSON.stringify(outcome.value)}`;
}

/** Every model and union sample must decode and re-encode unchanged in every language; returns whether all did. */
async function runSchemaRoundTrip(root: string, targets: readonly TargetBuild[], ir: Ir, io: Io, java: JavaWorkspace | undefined): Promise<boolean> {
  const samples = schemaSamples(ir);
  if (samples.length === 0) return true;
  const results = new Map<string, Outcome>();
  const problems: string[] = [];
  for (const target of targets) {
    const outcomes = await roundTrip(root, target, samples, java);
    for (const sample of samples) {
      const problem = roundTripProblem(sample, outcomes.get(sample.id));
      if (problem !== undefined) problems.push(`${target.language} schema ${sample.id}: ${problem}`);
      results.set(`${target.language}:${sample.id}`, problem === undefined ? "pass" : "fail");
    }
  }
  problems.forEach((line) => io.out(line));
  io.out("schema round-trip");
  renderMatrix({ cases: samples.map(({ id }) => ({ id, name: id })), languages: targets.map((target) => target.language), results })
    .trimEnd()
    .split("\n")
    .forEach((line) => io.out(line));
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

function runPythonTests(root: string, dir: string, target: TargetBuild, io: Io): boolean {
  const testDir = join(dir, PYTHON_TESTS);
  if (!existsSync(join(root, testDir)) || !listFiles(join(root, testDir)).some((path) => /(^|\/)test_[^/]*\.py$/.test(path))) {
    io.out(`no Python tests in ${testDir}/`);
    return true;
  }
  const result = spawnSync(PYTHON, ["-m", "unittest", "discover", "-s", testDir, "-t", testDir], {
    cwd: root,
    encoding: "utf8",
    env: pythonEnv({ PYTHONPATH: join(root, target.outDir) }),
  });
  if (result.error !== undefined) {
    io.out(`could not run the Python tests with ${PYTHON}: ${result.error.message}`);
    return false;
  }
  print(`${result.stdout}${result.stderr}`, io);
  return result.status === 0;
}

function runJavaTests(root: string, dir: string, target: TargetBuild, java: JavaWorkspace, io: Io): boolean {
  const testDir = join(root, dir, JAVA_TESTS);
  const tests = listFiles(testDir).filter((path) => path.endsWith("Test.java"));
  if (tests.length === 0) {
    io.out(`no Java tests in ${toPosix(join(dir, JAVA_TESTS))}/`);
    return true;
  }
  if (!java.compile()) return false;
  const compiled = compileJava(javaSources(testDir), java.path("tests"), [java.sdk]);
  if (!compiled.ok) {
    print(compiled.output, io);
    return false;
  }
  const run = runJava([java.sdk, java.path("tests")], `${target.module ?? ""}.runtime.TestRunner`, tests.map(className));
  print(run.output, io);
  return run.ok;
}

function runAuthorTests(root: string, dir: string, target: TargetBuild, ir: Ir, java: JavaWorkspace | undefined, io: Io): boolean {
  if (target.language === "typescript") return runTypeScriptTests(root, dir, io);
  if (target.language === "python") {
    const native = runPythonTests(root, dir, target, io);
    const workspace = mkdtempSync(join(tmpdir(), "sdkloom-py-"));
    try {
      return runTranspiledPython(root, dir, ir, target, workspace, io) && native;
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  }
  if (java === undefined) return false;
  const native = runJavaTests(root, dir, target, java, io);
  return runTranspiledJava(root, dir, ir, target, java, java.path("transpiled"), io) && native;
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
}

/** Builds and writes the SDK, then runs scenarios and tests from the given directories in every language. */
export async function runSuite(io: Io, options: SuiteOptions): Promise<boolean> {
  let java: JavaWorkspace | undefined;
  try {
    const project = await loadProject(io.cwd);
    const result = buildInMemory(project);
    writeBuild(io.cwd, result);
    reportBuilt(result, io);

    const javaTarget = result.targets.find((target) => target.language === "java");
    java = javaTarget === undefined ? undefined : javaWorkspace(io.cwd, javaTarget, io);
    const scenarios = loadScenarios(io.cwd, options.scenariosDir);
    const scenariosPassed = await runScenarios(io.cwd, scenarios, result.targets, result.ir, io, java);
    const schemaPassed = options.full ? await runSchemaRoundTrip(io.cwd, result.targets, result.ir, io, java) : true;
    const testsPassed = result.targets.map((target) => runAuthorTests(io.cwd, options.testsDir, target, result.ir, java, io));
    if (options.full) renderCoverage(apiCoverage(result.ir, scenarios, testSources(io.cwd, options.testsDir))).forEach((line) => io.out(line));
    return scenariosPassed && schemaPassed && testsPassed.every(Boolean);
  } finally {
    java?.dispose();
  }
}

export async function testCommand(io: Io): Promise<number> {
  try {
    const project = await loadProject(io.cwd);
    const passed = await runSuite(io, { scenariosDir: project.config.scenarios ?? "scenarios", testsDir: project.config.tests ?? "tests", full: true });
    return passed ? 0 : 1;
  } catch (error: unknown) {
    io.err(messageOf(error));
    return 1;
  }
}
