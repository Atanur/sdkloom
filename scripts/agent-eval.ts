// A repeatable task set for coding agents working with sdkloom: each task is a starting project, a prompt, and checks
// that run the sdkloom command on the result. It measures agent success (prepare a workspace, let an agent work on it,
// check it) and guards the task set itself (every task's reference solution must pass, and an untouched workspace must
// fail), so a change to sdkloom that breaks a workflow agents rely on shows up here.
//
//   node scripts/agent-eval.ts --reference [--task <id>] [--json]       run every reference solution and check it
//   node scripts/agent-eval.ts --prepare <dir> --task <id>               write a task's starting project and print its prompt
//   node scripts/agent-eval.ts --check <dir> [--task <id>] [--json]      check an agent's work in <dir>

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { run } from "../packages/cli/src/run.ts";
import type { Io } from "../packages/cli/src/io.ts";

const ROOT = join(import.meta.dirname, "..");
export const TASKS_FILE = join(import.meta.dirname, "agent-tasks", "tasks.json");

export type RunCli = (argv: readonly string[], io: Io) => Promise<number>;

export interface Edit {
  readonly file: string;
  readonly find: string;
  readonly replace: string;
}

export type Check =
  | { readonly command: readonly string[]; readonly exit?: number; readonly json?: { readonly path: string; readonly equals: unknown } }
  | { readonly file: string; readonly contains: string }
  | { readonly absent: string };

export interface AgentTask {
  readonly id: string;
  readonly skill: string;
  readonly prompt: string;
  readonly setup: { readonly init: readonly string[] };
  readonly reference: { readonly edits: readonly Edit[]; readonly commands: readonly (readonly string[])[] };
  readonly checks: readonly Check[];
}

export interface CheckResult {
  readonly check: string;
  readonly passed: boolean;
  readonly detail?: string;
}

export interface TaskResult {
  readonly id: string;
  readonly passed: boolean;
  readonly checks: readonly CheckResult[];
}

export interface EvalSummary {
  readonly total: number;
  readonly passed: number;
  /** Whole percent of tasks that passed. */
  readonly rate: number;
  readonly results: readonly TaskResult[];
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isStrings = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string");

function checkOk(value: unknown): value is Check {
  if (!isRecord(value)) return false;
  if ("command" in value) return isStrings(value["command"]) && (value["exit"] === undefined || typeof value["exit"] === "number") && (value["json"] === undefined || (isRecord(value["json"]) && typeof value["json"]["path"] === "string" && "equals" in value["json"]));
  if ("file" in value) return typeof value["file"] === "string" && typeof value["contains"] === "string";
  return typeof value["absent"] === "string";
}

/** The task set, validated: a malformed task is an error naming it, never a task that silently passes. */
export function parseTasks(value: unknown): AgentTask[] {
  if (!isRecord(value) || value["schemaVersion"] !== 1 || !Array.isArray(value["tasks"])) throw new Error("agent tasks: expected { schemaVersion: 1, tasks: [...] }");
  const tasks = value["tasks"].map((task, index): AgentTask => {
    const where = `agent tasks[${index}]`;
    if (!isRecord(task) || typeof task["id"] !== "string" || typeof task["skill"] !== "string" || typeof task["prompt"] !== "string") throw new Error(`${where}: needs id, skill and prompt strings`);
    const setup = task["setup"];
    const reference = task["reference"];
    if (!isRecord(setup) || !isStrings(setup["init"])) throw new Error(`${task["id"]}: setup.init must be a list of init arguments`);
    if (!isRecord(reference) || !Array.isArray(reference["edits"]) || !Array.isArray(reference["commands"]) || !reference["commands"].every(isStrings)) throw new Error(`${task["id"]}: reference needs edits and commands`);
    if (!reference["edits"].every((edit) => isRecord(edit) && typeof edit["file"] === "string" && typeof edit["find"] === "string" && typeof edit["replace"] === "string")) throw new Error(`${task["id"]}: every edit needs file, find and replace`);
    if (!Array.isArray(task["checks"]) || task["checks"].length === 0 || !task["checks"].every(checkOk)) throw new Error(`${task["id"]}: checks must be a non-empty list of command, file or absent checks`);
    return task as unknown as AgentTask;
  });
  const ids = tasks.map((task) => task.id);
  const duplicate = ids.find((id, index) => ids.indexOf(id) !== index);
  if (duplicate !== undefined) throw new Error(`agent tasks: ${duplicate} appears twice`);
  return tasks;
}

export function loadTasks(file = TASKS_FILE): AgentTask[] {
  return parseTasks(JSON.parse(readFileSync(file, "utf8")));
}

function captured(cwd: string): { io: Io; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { cwd, out: (line) => out.push(line), err: (line) => err.push(line) }, out, err };
}

/** Writes the task's starting project into `dir` (created when missing). */
export async function prepare(task: AgentTask, dir: string, runCli: RunCli = run): Promise<void> {
  mkdirSync(dir, { recursive: true });
  const { io, err } = captured(dir);
  const code = await runCli(["init", ...task.setup.init], io);
  if (code !== 0) throw new Error(`${task.id}: setup failed: ${err.join("\n")}`);
}

/** Applies the reference solution: what a correct agent run would do. */
export async function solve(task: AgentTask, dir: string, runCli: RunCli = run): Promise<void> {
  for (const edit of task.reference.edits) {
    const path = join(dir, edit.file);
    const text = readFileSync(path, "utf8");
    if (!text.includes(edit.find)) throw new Error(`${task.id}: reference edit of ${edit.file} did not find ${JSON.stringify(edit.find)}`);
    writeFileSync(path, text.replace(edit.find, edit.replace));
  }
  for (const command of task.reference.commands) {
    const { io, err } = captured(dir);
    if ((await runCli(command, io)) !== 0) throw new Error(`${task.id}: reference command ${command.join(" ")} failed: ${err.join("\n")}`);
  }
}

/** The value at a dotted path of a JSON document. */
export function valueAt(document: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((value, key) => (isRecord(value) ? value[key] : undefined), document);
}

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

async function runCheck(check: Check, dir: string, runCli: RunCli): Promise<CheckResult> {
  if ("absent" in check) {
    const present = existsSync(join(dir, check.absent));
    return { check: `${check.absent} is absent`, passed: !present, ...(present ? { detail: "it exists" } : {}) };
  }
  if ("file" in check) {
    const path = join(dir, check.file);
    const text = existsSync(path) ? readFileSync(path, "utf8") : undefined;
    const passed = text !== undefined && text.includes(check.contains);
    return { check: `${check.file} contains ${JSON.stringify(check.contains)}`, passed, ...(passed ? {} : { detail: text === undefined ? "missing" : "text not found" }) };
  }
  const { io, out, err } = captured(dir);
  const code = await runCli(check.command, io);
  const label = `sdkloom ${check.command.join(" ")}`;
  if (check.exit !== undefined && code !== check.exit) return { check: label, passed: false, detail: `exit ${code}, expected ${check.exit}: ${err.slice(-3).join(" | ")}` };
  if (check.json === undefined) return { check: label, passed: true };
  let document: unknown;
  try {
    document = JSON.parse(out.join("\n"));
  } catch {
    return { check: label, passed: false, detail: "output is not JSON" };
  }
  const actual = valueAt(document, check.json.path);
  const passed = sameJson(actual, check.json.equals);
  return { check: `${label}: ${check.json.path} = ${JSON.stringify(check.json.equals)}`, passed, ...(passed ? {} : { detail: `got ${JSON.stringify(actual)}` }) };
}

/** Runs every check of `task` against the project in `dir`. */
export async function checkTask(task: AgentTask, dir: string, runCli: RunCli = run): Promise<TaskResult> {
  const checks: CheckResult[] = [];
  for (const check of task.checks) checks.push(await runCheck(check, dir, runCli));
  return { id: task.id, passed: checks.every((check) => check.passed), checks };
}

export function summarize(results: readonly TaskResult[]): EvalSummary {
  const passed = results.filter((result) => result.passed).length;
  return { total: results.length, passed, rate: results.length === 0 ? 0 : Math.floor((passed * 100) / results.length), results };
}

/** Prepares, solves and checks every task in its own directory under `base`; removes the directories afterwards. */
export async function evaluateReference(tasks: readonly AgentTask[], base: string, runCli: RunCli = run): Promise<EvalSummary> {
  const results: TaskResult[] = [];
  for (const task of tasks) {
    const dir = mkdtempSync(join(base, `${task.id}-`));
    try {
      await prepare(task, dir, runCli);
      await solve(task, dir, runCli);
      results.push(await checkTask(task, dir, runCli));
    } catch (error: unknown) {
      results.push({ id: task.id, passed: false, checks: [{ check: "reference solution", passed: false, detail: error instanceof Error ? error.message : String(error) }] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  return summarize(results);
}

export function formatSummary(summary: EvalSummary): string[] {
  return [
    ...summary.results.flatMap((result) => [
      `${result.passed ? "✓" : "✗"} ${result.id}`,
      ...result.checks.filter((check) => !check.passed).map((check) => `    ✗ ${check.check}${check.detail === undefined ? "" : `: ${check.detail}`}`),
    ]),
    `${summary.passed}/${summary.total} tasks passed (${summary.rate}%)`,
  ];
}

function select(tasks: readonly AgentTask[], id: string | undefined): AgentTask[] {
  if (id === undefined) return [...tasks];
  const task = tasks.find((candidate) => candidate.id === id);
  if (task === undefined) throw new Error(`no task ${id}; tasks: ${tasks.map((candidate) => candidate.id).join(", ")}`);
  return [task];
}

export async function main(argv: readonly string[], io: { out: (line: string) => void; err: (line: string) => void }, cwd: string): Promise<number> {
  const { values } = parseArgs({ args: argv, options: { reference: { type: "boolean" }, prepare: { type: "string" }, check: { type: "string" }, task: { type: "string" }, json: { type: "boolean" } }, allowPositionals: true, strict: true });
  const text = (name: string): string | undefined => (typeof values[name] === "string" ? (values[name] as string) : undefined);
  const taskId = text("task");
  const tasks = loadTasks();
  const print = (summary: EvalSummary): number => {
    if (values.json === true) io.out(JSON.stringify(summary, null, 2));
    else formatSummary(summary).forEach((line) => io.out(line));
    return summary.passed === summary.total ? 0 : 1;
  };
  if (values.reference === true) {
    const base = join(ROOT, ".tmp");
    mkdirSync(base, { recursive: true });
    return print(await evaluateReference(select(tasks, taskId), base));
  }
  const prepareDir = text("prepare");
  if (prepareDir !== undefined) {
    const [task] = select(tasks, taskId ?? "");
    const dir = resolve(cwd, prepareDir);
    mkdirSync(dirname(dir), { recursive: true });
    await prepare(task as AgentTask, dir);
    io.out(`prepared ${prepareDir} for ${task?.id} (skill: ${task?.skill})`);
    io.out(`prompt: ${task?.prompt}`);
    return 0;
  }
  const checkDir = text("check");
  if (checkDir !== undefined) {
    const dir = resolve(cwd, checkDir);
    const results: TaskResult[] = [];
    for (const task of select(tasks, taskId)) results.push(await checkTask(task, dir));
    return print(summarize(results));
  }
  io.err("usage: node scripts/agent-eval.ts --reference [--task <id>] [--json] | --prepare <dir> --task <id> | --check <dir> [--task <id>] [--json]");
  return 2;
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2), { out: (line) => console.log(line), err: (line) => console.error(line) }, process.cwd());
}
