// sdkloom test — builds, runs every scenario against every target, then runs the author's tests per language.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { renderMatrix, type Outcome } from "@sdkloom/conformance";
import type { Ir } from "@sdkloom/ir";
import { buildInMemory, writeBuild, type TargetBuild } from "../build.ts";
import { listFiles, type Io } from "../io.ts";
import { loadProject } from "../project.ts";
import { judge, loadScenarios, type LoadedScenario, type Observation, type Scenario } from "../scenarios.ts";
import { observePython, PYTHON, pythonEnv } from "../scenarios-python.ts";
import { observeTypeScript } from "../scenarios-typescript.ts";
import { messageOf, reportBuilt } from "./build.ts";

/** Author tests live in <tests>/ for TypeScript and <tests>/python/ for Python. */
const PYTHON_TESTS = "python";

async function observe(root: string, target: TargetBuild, ir: Ir, scenarios: readonly Scenario[]): Promise<Map<string, Observation>> {
  if (target.language === "typescript") return observeTypeScript(root, target.outDir, ir, scenarios);
  return observePython(root, target.outDir, target.module ?? "", ir, scenarios);
}

/** Runs the scenarios for every target; returns whether all passed. */
async function runScenarios(root: string, loaded: readonly LoadedScenario[], targets: readonly TargetBuild[], ir: Ir, io: Io): Promise<boolean> {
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
    const observations = await observe(root, target, ir, valid);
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

export async function testCommand(io: Io): Promise<number> {
  try {
    const project = await loadProject(io.cwd);
    const result = buildInMemory(project);
    writeBuild(io.cwd, result);
    reportBuilt(result, io);

    const scenariosPassed = await runScenarios(io.cwd, loadScenarios(io.cwd, project.config.scenarios ?? "scenarios"), result.targets, result.ir, io);
    const testsDir = project.config.tests ?? "tests";
    const testsPassed = result.targets.map((target) =>
      target.language === "typescript" ? runTypeScriptTests(io.cwd, testsDir, io) : runPythonTests(io.cwd, testsDir, target, io),
    );
    return scenariosPassed && testsPassed.every(Boolean) ? 0 : 1;
  } catch (error: unknown) {
    io.err(messageOf(error));
    return 1;
  }
}
