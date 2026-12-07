// The release gate: the policy file, and what the evaluator makes of a run (spec: issue #45).

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkGatePolicy, CELL_STATUSES, evaluateGate, loadGatePolicy, renderGateJson, renderGateSummary } from "../src/gate.ts";
import { run } from "../src/run.ts";
import { observationOf, policyOf, targetOf } from "./gate-fixtures.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const root = mkdtempSync(join(REPO, ".tmp", "gate-"));
after(() => rmSync(root, { recursive: true, force: true }));

const POLICY = policyOf({ python: ["3.8", "3.15"] });
const PYTHON = targetOf("python", { "3.8": true, "3.15": true });

test("a complete matrix with zero skips passes and lists every cell as passed", () => {
  const report = evaluateGate(POLICY, observationOf([PYTHON], ["0001-a", "0002-b"]));
  assert.equal(report.ok, true);
  assert.deepEqual(report.violations, []);
  // 2 runtimes + 2 runtimes × 2 scenarios + 1 author-tests entry
  assert.deepEqual(report.counts, { passed: 7, failed: 0, skipped: 0, unsupported: 0, "not installed": 0 });
  assert.deepEqual(renderGateSummary(report), ["release gate passed: 7 passed, 0 failed, 0 skipped, 0 unsupported, 0 not installed"]);
});

test("a runtime that is not installed fails the gate, and so does each of its scenario cells", () => {
  const report = evaluateGate(POLICY, observationOf([targetOf("python", { "3.8": true, "3.15": false })], ["0001-a"]));
  assert.equal(report.ok, false);
  assert.equal(report.counts["not installed"], 2);
  assert.deepEqual(report.violations, ["runtime python python@3.15: not installed", "scenario python python@3.15 0001-a: not installed"]);
});

test("a scenario that failed or reported nothing is a violation; nothing is silently ignored", () => {
  const observed = observationOf([PYTHON], ["0001-a", "0002-b"], { "python@3.8:0001-a": "fail" });
  const results = new Map(observed.scenarioResults);
  results.delete("python@3.15:0002-b");
  const report = evaluateGate(POLICY, { ...observed, scenarioResults: results });
  assert.equal(report.ok, false);
  assert.equal(report.counts.failed, 1);
  assert.equal(report.counts.skipped, 1);
  // Entries sort as text, so python@3.15 comes before python@3.8.
  assert.deepEqual(report.violations, ["scenario python python@3.15 0002-b: skipped (it ran with no result)", "scenario python python@3.8 0001-a: failed"]);
});

test("the async client of a target is its own column", () => {
  const async = targetOf("python", { "3.8": true }, { async: true });
  const complete = evaluateGate(policyOf({ python: ["3.8"] }), observationOf([async], ["0001-a"]));
  assert.equal(complete.ok, true);
  assert.deepEqual(complete.entries.filter((entry) => entry.kind === "scenario").map((entry) => entry.runtime), ["python@3.8", "python@3.8+async"]);

  const results = new Map([["python@3.8:0001-a", "pass" as const]]);
  const missing = evaluateGate(policyOf({ python: ["3.8"] }), observationOf([async], ["0001-a"], {}, { scenarioResults: results }));
  assert.deepEqual(missing.violations, ["scenario python python@3.8+async 0001-a: skipped (it ran with no result)"]);
});

test("a skipped author test fails under zeroSkips and is only reported without it", () => {
  const skips = [{ language: "python", target: "python", file: "tests/a.test.ts", test: "retries", reason: "the harness dropped it" }];
  const strict = evaluateGate(POLICY, observationOf([PYTHON], ["s"], {}, { skippedTests: skips }));
  assert.equal(strict.ok, false);
  assert.equal(strict.counts.skipped, 1);
  assert.deepEqual(strict.violations, ['author-test python tests/a.test.ts "retries": skipped (the harness dropped it)']);

  const lenient = evaluateGate(policyOf({ python: ["3.8", "3.15"] }, { zeroSkips: false }), observationOf([PYTHON], ["s"], {}, { skippedTests: skips }));
  assert.equal(lenient.ok, true);
  assert.equal(lenient.counts.skipped, 1);
});

test("unsupported author-test syntax is `unsupported`, not `skipped`; a whole file counts too", () => {
  const skips = [
    { language: "java", target: "java", file: "tests/a.test.ts", test: "branches", reason: "SL-S002 `if` is not supported in tests" },
    { language: "java", target: "java", file: "tests/b.test.ts", reason: "SL-S001 a test needs a string name" },
  ];
  const report = evaluateGate(policyOf({ java: ["11"] }), observationOf([targetOf("java", { "11": true })], ["s"], {}, { skippedTests: skips }));
  assert.equal(report.ok, false);
  assert.equal(report.counts.unsupported, 2);
  assert.deepEqual(report.violations, [
    'author-test java tests/a.test.ts "branches": unsupported (SL-S002 `if` is not supported in tests)',
    "author-test java tests/b.test.ts: unsupported (SL-S001 a test needs a string name)",
  ]);
});

test("a skip without a target is attributed to its language", () => {
  const report = evaluateGate(POLICY, observationOf([PYTHON], ["s"], {}, { skippedTests: [{ language: "python", file: "tests/a.test.ts", reason: "SL-S009 nope" }] }));
  assert.equal(report.entries.find((entry) => entry.kind === "author-test")?.target, "python");
});

test("author tests that failed, did not run or do not exist fail the gate", () => {
  const failed = evaluateGate(POLICY, observationOf([targetOf("python", { "3.8": true, "3.15": true }, { authorTestsPassed: false })], ["s"]));
  assert.deepEqual(failed.violations, ["author-tests python: failed"]);
  const none = evaluateGate(POLICY, observationOf([targetOf("python", { "3.8": true, "3.15": true }, { authorTestFiles: 0 })], ["s"]));
  assert.deepEqual(none.violations, ["author-tests python: skipped (the project has no author tests)"]);
  const notRun = evaluateGate(POLICY, observationOf([targetOf("python", { "3.8": true, "3.15": true }, { authorTestsPassed: undefined })], ["s"]));
  assert.deepEqual(notRun.violations, ["author-tests python: skipped (the tests did not run)"]);
  const optional = evaluateGate(policyOf({ python: ["3.8", "3.15"] }, { authorTests: false }), observationOf([targetOf("python", { "3.8": true, "3.15": true }, { authorTestFiles: 0 })], ["s"]));
  assert.equal(optional.ok, true);
});

test("a required target the project does not configure, or a version its kit does not test, is unsupported", () => {
  const report = evaluateGate(policyOf({ python: ["3.8", "3.15", "3.99"], go: ["1.18"] }), observationOf([PYTHON], ["s"]));
  assert.equal(report.ok, false);
  assert.equal(report.counts.unsupported, 2);
  assert.deepEqual(report.violations, [
    "target go: unsupported (the policy requires it but the project does not configure it)",
    "runtime python python@3.99: unsupported (the policy requires it but the kit does not test it)",
  ]);
});

test("drift the other way fails too: a configured target or tested version the policy leaves out", () => {
  const observed = observationOf([PYTHON, targetOf("go", { "1.18": true })], ["s"]);
  const report = evaluateGate(policyOf({ python: ["3.8"] }), observed);
  assert.deepEqual(report.violations, ["runtime python@3.15 is tested but not in the policy", "target go is configured but not in the policy"]);
});

test("an empty matrix, or scenarios required of a project without any, never passes", () => {
  assert.deepEqual(evaluateGate(policyOf({}), observationOf([], [])).violations.slice(0, 1), ["the policy requires no targets"]);
  assert.equal(evaluateGate(policyOf({}), observationOf([], [])).ok, false);
  const none = evaluateGate(POLICY, observationOf([PYTHON], []));
  assert.deepEqual(none.violations, ["the policy requires scenarios but the project has none"]);
  assert.equal(evaluateGate(policyOf({ python: ["3.8", "3.15"] }, { scenarios: false }), observationOf([PYTHON], [])).ok, true);
});

test("a kit that lists no versions is one runtime named after the target", () => {
  const observed = observationOf([{ ...targetOf("rust", {}), runtimes: [{ label: "rust", installed: true }] }], ["s"]);
  assert.equal(evaluateGate(policyOf({ rust: [] }), observed).ok, true);
  assert.equal(evaluateGate(policyOf({ rust: ["1.70"] }), observed).ok, false);
});

test("schema round-trips are cells too", () => {
  const schemaResults = new Map([["python@3.8:Pet", "pass" as const], ["python@3.15:Pet", "fail" as const]]);
  const report = evaluateGate(POLICY, observationOf([PYTHON], ["s"], {}, { schemaSamples: ["Pet"], schemaResults }));
  assert.deepEqual(report.violations, ["schema python python@3.15 Pet: failed"]);
});

test("the JSON report is machine-readable, distinguishes the four statuses and is stable", () => {
  const observed = observationOf([targetOf("python", { "3.8": true, "3.15": false })], ["s"], {}, { skippedTests: [{ language: "python", target: "python", file: "tests/a.test.ts", test: "t", reason: "SL-S002 x" }, { language: "python", target: "python", file: "tests/a.test.ts", test: "u", reason: "dropped" }] });
  const report = evaluateGate(POLICY, observed);
  const parsed = JSON.parse(renderGateJson(report)) as Record<string, unknown>;
  assert.deepEqual(Object.keys(parsed), ["schemaVersion", "policyVersion", "ok", "counts", "entries", "violations"]);
  assert.equal(parsed["schemaVersion"], 1);
  assert.equal(parsed["ok"], false);
  assert.deepEqual(Object.keys(parsed["counts"] as object), ["passed", "failed", "skipped", "unsupported", "not installed"]);
  assert.deepEqual(CELL_STATUSES, ["passed", "failed", "skipped", "unsupported", "not installed"]);
  const statuses = new Set((parsed["entries"] as { status: string }[]).map((entry) => entry.status));
  assert.deepEqual([...statuses].sort(), ["not installed", "passed", "skipped", "unsupported"]);
  // The same run always renders the same document, whatever order the observations came in.
  const shuffled = { ...observed, skippedTests: [...observed.skippedTests].reverse(), targets: [...observed.targets].reverse() };
  assert.equal(renderGateJson(evaluateGate(POLICY, shuffled)), renderGateJson(report));
  assert.equal(renderGateJson(report).includes(root), false);
});

test("the policy must be version 1 with known keys, and an invalid file is never an empty policy", () => {
  assert.deepEqual(checkGatePolicy(POLICY), { policy: POLICY });
  const issues = (value: unknown): string => ("issues" in checkGatePolicy(value) ? (checkGatePolicy(value) as { issues: string[] }).issues.join("; ") : "");
  assert.match(issues({ ...POLICY, version: 2 }), /"version" must be 1, not 2/);
  assert.match(issues({ ...POLICY, extra: true }), /unknown key "extra"/);
  assert.match(issues({ ...POLICY, require: { scenarios: true, authorTests: true, zeroSkips: true, zeroSkip: true } }), /require: unknown key "zeroSkip"/);
  assert.match(issues({ ...POLICY, require: { scenarios: true, authorTests: true } }), /require.zeroSkips must be true or false/);
  assert.match(issues({ ...POLICY, targets: { python: "3.8" } }), /targets.python must be a list/);
  assert.match(issues({ ...POLICY, targets: { python: ["3.8", "3.8"] } }), /lists a version twice/);
  assert.match(issues([]), /must be a JSON object/);

  writeFileSync(join(root, "good.json"), JSON.stringify(POLICY));
  writeFileSync(join(root, "bad.json"), JSON.stringify({ version: 2 }));
  writeFileSync(join(root, "broken.json"), "{");
  assert.deepEqual(loadGatePolicy(join(root, "good.json")), POLICY);
  assert.throws(() => loadGatePolicy(join(root, "absent.json"), "absent.json"), /absent.json: file not found/);
  assert.throws(() => loadGatePolicy(join(root, "bad.json"), "bad.json"), /bad.json is invalid/);
  assert.throws(() => loadGatePolicy(join(root, "broken.json"), "broken.json"), /broken.json: cannot be read/);
});

async function sdkloom(...argv: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, { cwd: root, out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out, err };
}

test("sdkloom test --gate fails closed on a missing policy and --json needs --gate", async () => {
  const missing = await sdkloom("test", "--gate", "absent.json");
  assert.equal(missing.code, 1);
  assert.match(missing.err.join("\n"), /release gate policy absent.json: file not found/);
  const invalid = await sdkloom("test", "--gate", "bad.json");
  assert.equal(invalid.code, 1);
  assert.match(invalid.err.join("\n"), /bad.json is invalid/);
  const json = await sdkloom("test", "--json");
  assert.equal(json.code, 2);
  assert.match(json.err.join("\n"), /--json prints the release gate report; pass --gate/);
});
