// File-system and output helpers shared by CLI commands.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

export interface Io {
  /** Directory relative paths are resolved against. */
  readonly cwd: string;
  /** The config file named by --config (relative to cwd); undefined means sdkloom.config.ts. */
  readonly config?: string;
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
  /** Called for every test the transpiler could not translate, for `sdkloom test --strict`. */
  readonly onSkip?: (skip: SkippedTest) => void;
  /** Stops a long-running command (`sdkloom watch`) cleanly; set by the executable on Ctrl-C. */
  readonly signal?: AbortSignal;
}

/** A test the transpiler skipped, or a whole test file it could not read. */
export interface SkippedTest {
  readonly language: string;
  /** The target (a variant is its own target: "python-py27"); the release gate reports skips per target. */
  readonly target?: string;
  readonly file: string;
  /** The test's name; undefined when the whole file was skipped. */
  readonly test?: string;
  readonly reason: string;
}

export type JsonResult = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly message: string };

/** Turns an OS path into the "/"-separated form used in all CLI output. */
export function toPosix(path: string): string {
  return path.split(sep).join("/");
}

/**
 * `path` under `root`, refusing absolute paths, `.`/`..` escapes and NUL bytes. A target's output directory or file
 * name comes from a config or a generated tree; neither may write outside the project.
 */
export function containedPath(root: string, path: string, what: string): string {
  if (path === "" || path.includes("\0")) throw new Error(`${what} is empty or contains a NUL byte`);
  const full = resolve(root, path);
  const inside = relative(root, full);
  if (inside === "" || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) throw new Error(`${what} escapes ${root}: ${path}`);
  return full;
}

export function readJson(path: string, display: string): JsonResult {
  if (!existsSync(path)) return { ok: false, message: `${display}: file not found` };
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    return { ok: true, value };
  } catch (error: unknown) {
    return { ok: false, message: `${display}: invalid JSON (${error instanceof Error ? error.message : String(error)})` };
  }
}

/** Lists files under `dir` recursively as sorted "/"-separated relative paths. Missing dir → []. */
export function listFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true })
    .filter((path) => statSync(join(dir, path)).isFile())
    .map(toPosix)
    .sort();
}

export function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

export function summary(subject: string, issueCount: number): string {
  return `${subject}, ${issueCount === 0 ? "no issues" : plural(issueCount, "issue")}`;
}

export function compareText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
