// sdkloom test — builds, runs scenarios against the generated SDK, then runs the author's tests.

import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { renderMatrix, type Outcome } from "@sdkloom/conformance";
import { buildInMemory, writeBuild } from "../build.ts";
import { listFiles, plural, type Io } from "../io.ts";
import { loadProject } from "../project.ts";
import { runScenarios, type ScenarioOutcome } from "../scenarios.ts";
import { messageOf } from "./build.ts";

const LANGUAGE = "typescript";

function reportScenarios(outcomes: readonly ScenarioOutcome[], io: Io): void {
  if (outcomes.length === 0) return;
  outcomes.filter((outcome) => !outcome.passed).forEach((outcome) => outcome.problems.forEach((problem) => io.out(`${outcome.id}: ${problem}`)));
  const results = new Map<string, Outcome>(outcomes.map((outcome) => [`${LANGUAGE}:${outcome.id}`, outcome.passed ? "pass" : "fail"]));
  renderMatrix({ cases: outcomes.map(({ id, name }) => ({ id, name })), languages: [LANGUAGE], results })
    .trimEnd()
    .split("\n")
    .forEach((line) => io.out(line));
}

function runAuthorTests(root: string, dir: string, io: Io): boolean {
  const files = listFiles(join(root, dir))
    .filter((path) => path.endsWith(".test.ts"))
    .map((path) => join(dir, path));
  if (files.length === 0) {
    io.out(`no tests in ${dir}/`);
    return true;
  }
  // A test runner started from inside another test run must not report to the outer one.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "NODE_TEST_CONTEXT"));
  const result = spawnSync(process.execPath, ["--test", "--test-reporter=tap", ...files], { cwd: root, encoding: "utf8", env });
  `${result.stdout}${result.stderr}`
    .split("\n")
    .filter((line) => line !== "")
    .forEach((line) => io.out(line));
  return result.status === 0;
}

export async function testCommand(io: Io): Promise<number> {
  try {
    const project = await loadProject(io.cwd);
    const result = buildInMemory(project);
    writeBuild(io.cwd, result);
    io.out(`built ${result.outDir} (${plural(result.files.size, "file")})`);

    const outcomes = await runScenarios(io.cwd, project.config.scenarios ?? "scenarios", result.outDir, result.ir);
    reportScenarios(outcomes, io);
    const testsPassed = runAuthorTests(io.cwd, project.config.tests ?? "tests", io);
    return outcomes.every((outcome) => outcome.passed) && testsPassed ? 0 : 1;
  } catch (error: unknown) {
    io.err(messageOf(error));
    return 1;
  }
}
