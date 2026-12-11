import { after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { checkTask, evaluateReference, formatSummary, loadTasks, main, parseTasks, prepare, summarize, valueAt } from "./agent-eval.ts";

const ROOT = join(import.meta.dirname, "..");
mkdirSync(join(ROOT, ".tmp"), { recursive: true });
const base = mkdtempSync(join(ROOT, ".tmp", "agent-eval-"));
after(() => rmSync(base, { recursive: true, force: true }));

const tasks = loadTasks();

test("the task set covers the author skills and every task is well formed", () => {
  assert.ok(tasks.length >= 5);
  const skills = new Set(tasks.map((task) => task.skill));
  for (const skill of ["add-operation", "prepare-release", "start-from-openapi"]) {
    assert.ok(skills.has(skill), skill);
    assert.ok(existsSync(join(ROOT, "skills", skill, "SKILL.md")), `skills/${skill}/SKILL.md`);
  }
});

test("every reference solution passes its checks", async () => {
  const summary = await evaluateReference(tasks, base);
  assert.equal(summary.passed, summary.total, formatSummary(summary).join("\n"));
  assert.equal(summary.rate, 100);
});

test("an untouched starting project fails every task, so the checks measure the work", async () => {
  for (const task of tasks) {
    const dir = mkdtempSync(join(base, `untouched-${task.id}-`));
    await prepare(task, dir);
    const result = await checkTask(task, dir);
    assert.equal(result.passed, false, `${task.id} passes without any work`);
  }
});

test("malformed task sets are refused with the task named", () => {
  const good = { id: "a", skill: "s", prompt: "p", setup: { init: [] }, reference: { edits: [], commands: [] }, checks: [{ absent: "x" }] };
  assert.throws(() => parseTasks({ schemaVersion: 2, tasks: [] }), /schemaVersion: 1/);
  assert.throws(() => parseTasks({ schemaVersion: 1, tasks: [{ ...good, checks: [] }] }), /a: checks must be a non-empty list/);
  assert.throws(() => parseTasks({ schemaVersion: 1, tasks: [{ ...good, checks: [{ command: "build" }] }] }), /a: checks/);
  assert.throws(() => parseTasks({ schemaVersion: 1, tasks: [{ ...good, reference: { edits: [{ file: "x" }], commands: [] } }] }), /every edit needs/);
  assert.throws(() => parseTasks({ schemaVersion: 1, tasks: [good, good] }), /a appears twice/);
  assert.throws(() => parseTasks({ schemaVersion: 1, tasks: [{ id: "b" }] }), /needs id, skill and prompt/);
  assert.equal(parseTasks({ schemaVersion: 1, tasks: [good] }).length, 1);
});

test("helpers: dotted JSON paths and the summary rate", () => {
  assert.deepEqual(valueAt({ a: { b: [1] } }, "a.b"), [1]);
  assert.deepEqual(valueAt({ a: { b: { c: 2 } } }, "a.b"), { c: 2 });
  assert.equal(valueAt({ a: 1 }, "a.b"), undefined);
  assert.deepEqual(summarize([{ id: "x", passed: true, checks: [] }, { id: "y", passed: false, checks: [] }, { id: "z", passed: false, checks: [] }]).rate, 33);
  assert.equal(summarize([]).rate, 0);
});

test("the command prepares a workspace, checks it, and explains its usage", async () => {
  const out: string[] = [];
  const err: string[] = [];
  const io = { out: (line: string) => out.push(line), err: (line: string) => err.push(line) };
  assert.equal(await main(["--prepare", "work", "--task", "release-workflow"], io, base), 0);
  assert.match(out.join("\n"), /prompt: Add a GitHub Actions release workflow/);
  assert.equal(await main(["--check", "work", "--task", "release-workflow", "--json"], io, base), 1);
  assert.equal((JSON.parse(out.slice(2).join("\n")) as { passed: number }).passed, 0);
  assert.equal(await main([], io, base), 2);
  await assert.rejects(main(["--check", "work", "--task", "nope"], io, base), /no task nope/);
});
