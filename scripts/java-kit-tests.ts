// Compiles the Java kit with its tests for Java 11 and runs them with the kit's own TestRunner.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listFiles } from "../packages/cli/src/io.ts";
import { className, compileJava, javaSources, runJava } from "../packages/cli/src/java.ts";

const KIT = join(import.meta.dirname, "..", "kits", "java");
const TESTS = join(KIT, "tests");

const classes = mkdtempSync(join(tmpdir(), "sdkloom-java-kit-"));
try {
  const compiled = compileJava(javaSources(join(KIT, "src"), TESTS), classes);
  if (!compiled.ok) {
    console.error(compiled.output);
    process.exitCode = 1;
  } else {
    const tests = listFiles(TESTS).filter((path) => path.endsWith("Test.java")).map(className);
    const run = runJava([classes], "dev.sdkloom.runtime.TestRunner", tests);
    console.log(run.output.trimEnd());
    process.exitCode = run.ok ? 0 : 1;
  }
} finally {
  rmSync(classes, { recursive: true, force: true });
}
