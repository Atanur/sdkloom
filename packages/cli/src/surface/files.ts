// Reads the source files that make up an SDK's public API: which files count, and how to read a directory or a single file.
// Imported by commands/compare.ts. The same filter is applied to the old SDK on disk and to the generated SDK in memory,
// so comparing an SDK with itself finds no difference.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import type { Language } from "../kits.ts";
import type { SourceFile } from "./types.ts";

const EXTENSIONS: Readonly<Record<Language, string>> = { typescript: ".ts", python: ".py", java: ".java", go: ".go", rust: ".rs", csharp: ".cs" };

/** Directories that never hold public API: dependencies, build output, tests, and the runtime kit sdkloom copies into every SDK. */
const SKIPPED_DIRECTORIES = new Set(["node_modules", ".git", "dist", "build", "target", "bin", "obj", "vendor", "__pycache__", "test", "tests", "__tests__", "testdata", "runtime", "_runtime", "sdkruntime", "Runtime"]);

const TEST_FILE: Readonly<Record<Language, RegExp>> = {
  typescript: /(\.d|\.test|\.spec)\.ts$/,
  python: /(^test_.*|_test|^conftest|^setup)\.py$/,
  java: /Tests?\.java$/,
  go: /_test\.go$/,
  rust: /^$/,
  csharp: /Tests?\.cs$/,
};

/** Whether a "/"-separated path relative to the SDK root can hold public API for the language. */
export function isApiFile(language: Language, path: string): boolean {
  const segments = path.split("/");
  const file = segments[segments.length - 1] ?? "";
  if (!file.endsWith(EXTENSIONS[language])) return false;
  if (segments.slice(0, -1).some((segment) => SKIPPED_DIRECTORIES.has(segment) || /mock$/i.test(segment) || (language === "python" && segment.startsWith("_")))) return false;
  if (TEST_FILE[language].test(file)) return false;
  if (/^(testing|mock)\.[a-z]+$/i.test(file)) return false;
  return !(language === "python" && file.startsWith("_") && file !== "__init__.py");
}

function walk(root: string, relative: string, language: Language, found: SourceFile[]): void {
  for (const entry of readdirSync(join(root, relative), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const path = relative === "" ? entry.name : `${relative}/${entry.name}`;
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) walk(root, path, language, found);
    } else if (entry.isFile() && isApiFile(language, path)) found.push({ path, text: readFileSync(join(root, path), "utf8") });
  }
}

/** Source files under `path` (a directory, or one file read as given); throws when the path does not exist. */
export function readSources(path: string, language: Language): SourceFile[] {
  const stats = statSync(path);
  if (stats.isFile()) return [{ path: basename(path), text: readFileSync(path, "utf8") }];
  const found: SourceFile[] = [];
  walk(path, "", language, found);
  return found;
}

/** The generated files of one target (outDir-relative paths) that can hold public API. */
export function apiFilesOf(files: ReadonlyMap<string, string>, language: Language): SourceFile[] {
  return [...files].filter(([path]) => isApiFile(language, path)).map(([path, text]) => ({ path, text }));
}
