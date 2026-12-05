// Runs the Python and Java kits' own tests on every version the kit tests (kits/<lang>/versions.json) that is installed.
// The Java kit is compiled once for Java 11 and run on each JDK.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listFiles } from "../packages/cli/src/io.ts";
import { className, compileJava, javaSources, runJava } from "../packages/cli/src/java.ts";
import { installed, runtimesFor } from "../packages/cli/src/runtimes.ts";

const KITS = join(import.meta.dirname, "..", "kits");

function missing(language: "python" | "java"): void {
  runtimesFor(language)
    .filter((runtime) => runtime.command === undefined)
    .forEach((runtime) => console.log(`${runtime.label} not run: not installed; ${runtime.hint}`));
}

function pythonKit(): boolean {
  missing("python");
  return installed(runtimesFor("python"))
    .map((runtime) => {
      console.log(`python kit tests on ${runtime.label}`);
      const result = spawnSync(runtime.command, ["-m", "unittest", "discover", "-s", join(KITS, "python", "tests")], {
        stdio: "inherit",
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
      });
      return result.status === 0;
    })
    .every(Boolean);
}

function javaKit(): boolean {
  missing("java");
  const tests = join(KITS, "java", "tests");
  const classes = mkdtempSync(join(tmpdir(), "sdkloom-java-kit-"));
  try {
    const compiled = compileJava(javaSources(join(KITS, "java", "src"), tests), classes);
    if (!compiled.ok) {
      console.error(compiled.output);
      return false;
    }
    const names = listFiles(tests).filter((path) => path.endsWith("Test.java")).map(className);
    return installed(runtimesFor("java"))
      .map((runtime) => {
        console.log(`java kit tests on ${runtime.label}`);
        const run = runJava([classes], "dev.sdkloom.runtime.TestRunner", names, undefined, runtime.command);
        console.log(run.output.trimEnd());
        return run.ok;
      })
      .every(Boolean);
  } finally {
    rmSync(classes, { recursive: true, force: true });
  }
}

const which = process.argv[2];
const passed = which === "python" ? pythonKit() : which === "java" ? javaKit() : pythonKit() && javaKit();
process.exitCode = passed ? 0 : 1;
