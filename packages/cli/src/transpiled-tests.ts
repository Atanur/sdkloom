// TypeScript tests transpiled to Python, Java, Go, Rust and C# (spec/subset.md, "Tests") and run next to the author's native tests.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Ir } from "@sdkloom/ir";
import { parseTestFile, translateTests, TranspileError, type TestTarget, type TranslatedTests } from "@sdkloom/transpile";
import type { TargetBuild } from "./build.ts";
import { compareText, listFiles, plural, type Io, type SkippedTest } from "./io.ts";
import { compileJava, javaSources, runJava } from "./java.ts";
import { installed, spawnCommand, type Runtime } from "./runtimes.ts";
import { pythonEnv } from "./scenarios-python.ts";

export interface JavaClasses {
  readonly sdk: string;
  readonly compile: () => boolean;
}

function print(text: string, io: Io): void {
  text
    .split("\n")
    .filter((line) => line !== "")
    .forEach((line) => io.out(line));
}

/**
 * Reports the tests the transpiler skipped, grouped by language, and returns whether `--strict` accepts that. A skipped
 * test silently loses coverage in one language, so `--strict` fails on any.
 */
export function reportSkips(skips: readonly SkippedTest[], strict: boolean, io: Io): boolean {
  if (skips.length === 0) return true;
  const sorted = [...skips].sort(
    (a, b) => compareText(a.language, b.language) || compareText(a.file, b.file) || compareText(a.test ?? "", b.test ?? ""),
  );
  const counts = new Map<string, number>();
  sorted.forEach((skip) => counts.set(skip.language, (counts.get(skip.language) ?? 0) + 1));
  io.out(`${plural(sorted.length, "test")} not transpiled (${[...counts].map(([language, count]) => `${language} ${count}`).join(", ")}):`);
  sorted.forEach((skip) => io.out(`  ${skip.language} ${skip.file} ${skip.test === undefined ? "(whole file)" : `"${skip.test}"`}: ${skip.reason}`));
  if (!strict) return true;
  io.err(`${plural(sorted.length, "test")} not transpiled; --strict fails on skipped tests`);
  return false;
}

/** Translates every tests/*.test.ts for one language and reports what was transpiled and what was skipped. */
export function translateAll(root: string, dir: string, ir: Ir, target: TargetBuild, test: TestTarget, io: Io): TranslatedTests[] {
  const files = listFiles(join(root, dir)).filter((path) => path.endsWith(".test.ts") && !path.includes("/"));
  const results: TranslatedTests[] = [];
  for (const path of files) {
    const file = `${dir}/${path}`;
    try {
      const parsed = parseTestFile(file, readFileSync(join(root, dir, path), "utf8"));
      const result = translateTests(ir, parsed, test);
      io.out(`${file} → ${target.language}: ${result.translated.length} of ${result.translated.length + result.skipped.length} tests transpiled`);
      result.skipped.forEach((item) => {
        io.out(`  skipped "${item.name}": ${item.reason}`);
        io.onSkip?.({ language: target.language, target: target.name, file, test: item.name, reason: item.reason });
      });
      if (result.translated.length > 0) results.push(result);
    } catch (error: unknown) {
      if (!(error instanceof TranspileError)) throw error;
      io.out(`${file} → ${target.language}: not transpiled: ${error.message}`);
      io.onSkip?.({ language: target.language, target: target.name, file, reason: error.message });
    }
  }
  return results;
}

export function writeTranslated(base: string, results: readonly TranslatedTests[]): void {
  results.forEach((result) => {
    mkdirSync(dirname(join(base, result.path)), { recursive: true });
    writeFileSync(join(base, result.path), result.code);
  });
}

export function runTranspiledPython(root: string, dir: string, ir: Ir, target: TargetBuild, workspace: string, runtimes: readonly Runtime[], io: Io): boolean {
  const results = translateAll(root, dir, ir, target, { language: "python", module: target.module ?? "" }, io);
  if (results.length === 0) return true;
  const out = join(workspace, "python-transpiled");
  writeTranslated(out, results);
  return installed(runtimes)
    .map((runtime) => {
      io.out(`transpiled tests on ${runtime.label}`);
      const run = spawnCommand(runtime.command, ["-m", "unittest", "discover", "-s", out, "-t", out], { cwd: root, env: pythonEnv({ PYTHONPATH: join(root, target.outDir) }) });
      if (run.error !== undefined) {
        io.out(`could not run the transpiled Python tests with ${runtime.command.join(" ")}: ${run.error.message}`);
        return false;
      }
      print(`${run.stdout}${run.stderr}`, io);
      return run.status === 0;
    })
    .every(Boolean);
}

export function runTranspiledJava(root: string, dir: string, ir: Ir, target: TargetBuild, java: JavaClasses, workspace: string, runtimes: readonly Runtime[], io: Io): boolean {
  const results = translateAll(root, dir, ir, target, { language: "java", javaPackage: target.module ?? "" }, io);
  if (results.length === 0) return true;
  if (!java.compile()) return false;
  const sources = join(workspace, "java-transpiled-src");
  const classes = join(workspace, "java-transpiled");
  writeTranslated(sources, results);
  const compiled = compileJava(javaSources(sources), classes, [java.sdk]);
  if (!compiled.ok) {
    print(compiled.output, io);
    return false;
  }
  const tests = results.flatMap((result) => (result.className === undefined ? [] : [result.className]));
  return installed(runtimes)
    .map((runtime) => {
      io.out(`transpiled tests on ${runtime.label}`);
      const run = runJava([java.sdk, classes], `${target.module ?? ""}.runtime.TestRunner`, tests, undefined, runtime.command);
      print(run.output, io);
      return run.ok;
    })
    .every(Boolean);
}
