// File-system and output helpers shared by CLI commands.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, sep } from "node:path";

export interface Io {
  /** Directory relative paths are resolved against. */
  readonly cwd: string;
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

export type JsonResult = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly message: string };

/** Turns an OS path into the "/"-separated form used in all CLI output. */
export function toPosix(path: string): string {
  return path.split(sep).join("/");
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
