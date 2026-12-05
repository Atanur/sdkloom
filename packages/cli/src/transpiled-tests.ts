// TypeScript tests transpiled to Python and Java (spec/subset.md, "Tests") and run next to the author's native tests.

import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Ir } from "@sdkloom/ir";
import { parseTestFile, translateTests, TranspileError, type TranslatedTests } from "@sdkloom/transpile";
import type { TargetBuild } from "./build.ts";
import { listFiles, type Io } from "./io.ts";
import { compileJava, javaSources, runJava } from "./java.ts";
import { installed, type Runtime } from "./runtimes.ts";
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

/** Translates every tests/*.test.ts for one language and reports what was transpiled and what was skipped. */
function translateAll(root: string, dir: string, ir: Ir, target: TargetBuild, io: Io): TranslatedTests[] {
  const files = listFiles(join(root, dir)).filter((path) => path.endsWith(".test.ts") && !path.includes("/"));
  const results: TranslatedTests[] = [];
  for (const path of files) {
    const file = `${dir}/${path}`;
    try {
      const parsed = parseTestFile(file, readFileSync(join(root, dir, path), "utf8"));
      const result = translateTests(ir, parsed, target.language === "python" ? { language: "python", module: target.module ?? "" } : { language: "java", javaPackage: target.module ?? "" });
      io.out(`${file} → ${target.language}: ${result.translated.length} of ${result.translated.length + result.skipped.length} tests transpiled`);
      result.skipped.forEach((item) => io.out(`  skipped "${item.name}": ${item.reason}`));
      if (result.translated.length > 0) results.push(result);
    } catch (error: unknown) {
      if (!(error instanceof TranspileError)) throw error;
      io.out(`${file} → ${target.language}: not transpiled: ${error.message}`);
    }
  }
  return results;
}

function write(base: string, results: readonly TranslatedTests[]): void {
  results.forEach((result) => {
    mkdirSync(dirname(join(base, result.path)), { recursive: true });
    writeFileSync(join(base, result.path), result.code);
  });
}

export function runTranspiledPython(root: string, dir: string, ir: Ir, target: TargetBuild, workspace: string, runtimes: readonly Runtime[], io: Io): boolean {
  const results = translateAll(root, dir, ir, target, io);
  if (results.length === 0) return true;
  const out = join(workspace, "python-transpiled");
  write(out, results);
  return installed(runtimes)
    .map((runtime) => {
      io.out(`transpiled tests on ${runtime.label}`);
      const run = spawnSync(runtime.command, ["-m", "unittest", "discover", "-s", out, "-t", out], { cwd: root, encoding: "utf8", env: pythonEnv({ PYTHONPATH: join(root, target.outDir) }) });
      if (run.error !== undefined) {
        io.out(`could not run the transpiled Python tests with ${runtime.command}: ${run.error.message}`);
        return false;
      }
      print(`${run.stdout}${run.stderr}`, io);
      return run.status === 0;
    })
    .every(Boolean);
}

export function runTranspiledJava(root: string, dir: string, ir: Ir, target: TargetBuild, java: JavaClasses, workspace: string, runtimes: readonly Runtime[], io: Io): boolean {
  const results = translateAll(root, dir, ir, target, io);
  if (results.length === 0) return true;
  if (!java.compile()) return false;
  const sources = join(workspace, "java-transpiled-src");
  const classes = join(workspace, "java-transpiled");
  write(sources, results);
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
