// Compiling and running Java with the JDK on the PATH: generated SDKs, scenario harness and author tests.

import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join, sep } from "node:path";
import { listFiles } from "./io.ts";

export const JAVAC = process.env["SDKLOOM_JAVAC"] ?? "javac";
export const JAVA = process.env["SDKLOOM_JAVA"] ?? "java";
/** The default package supports Java 11+, so it is compiled for 11 whatever JDK runs the build; variants pass their own release. */
export const JAVA_RELEASE = "11";
const PATH_SEPARATOR = sep === "\\" ? ";" : ":";
const RUN_TIMEOUT_MS = 300_000;

export interface JavaResult {
  readonly ok: boolean;
  readonly output: string;
}

/** Every .java file under the given directories, as absolute paths. */
export function javaSources(...dirs: readonly string[]): string[] {
  return dirs.flatMap((dir) => listFiles(dir).filter((path) => path.endsWith(".java")).map((path) => join(dir, path)));
}

/** "dev/sdkloom/runtime/HttpTest.java" → "dev.sdkloom.runtime.HttpTest" */
export function className(relativePath: string): string {
  return relativePath.replace(/\.java$/, "").split("/").join(".");
}

export function classpath(entries: readonly string[]): string {
  return entries.join(PATH_SEPARATOR);
}

function result(spawned: ReturnType<typeof spawnSync>, tool: string): JavaResult {
  if (spawned.error !== undefined) return { ok: false, output: `could not run ${tool}: ${spawned.error.message}` };
  return { ok: spawned.status === 0, output: `${spawned.stdout}${spawned.stderr}` };
}

/** Compiles sources for the given Java release (default 11) into the classes directory. */
export function compileJava(sources: readonly string[], classes: string, extraClasspath: readonly string[] = [], release: string = JAVA_RELEASE): JavaResult {
  mkdirSync(classes, { recursive: true });
  // Recent JDKs warn that release 8 is obsolete; the warning is not news to someone building a Java 8 variant.
  const args = ["--release", release, "-Xlint:-options", "-encoding", "UTF-8", "-d", classes, ...(extraClasspath.length > 0 ? ["-cp", classpath(extraClasspath)] : []), ...sources];
  return result(spawnSync(JAVAC, args, { encoding: "utf8", timeout: RUN_TIMEOUT_MS }), JAVAC);
}

/** The java launcher of a JDK home. */
export function javaIn(home: string): string {
  return join(home, "bin", "java");
}

/** Runs a class with the given java launcher (default: SDKLOOM_JAVA or java on the PATH). */
export function runJava(cp: readonly string[], mainClass: string, args: readonly string[], input?: string, java: readonly string[] = [JAVA]): JavaResult & { readonly stdout: string } {
  const spawned = spawnSync(java[0] ?? JAVA, [...java.slice(1), "-cp", classpath(cp), mainClass, ...args], { encoding: "utf8", timeout: RUN_TIMEOUT_MS, ...(input === undefined ? {} : { input }) });
  return { ...result(spawned, java.join(" ")), stdout: spawned.error === undefined ? spawned.stdout : "" };
}

export const JAVADOC = process.env["SDKLOOM_JAVADOC"] ?? "javadoc";

/**
 * HTML documentation, as Maven Central requires next to every jar. Source files are passed one by one: recent javadoc
 * versions crash on -subpackages with --release 8.
 */
export function javadoc(sources: readonly string[], out: string, release: string = JAVA_RELEASE): JavaResult {
  const spawned = spawnSync(JAVADOC, ["-quiet", "-Xdoclint:none", "--release", release, "-encoding", "UTF-8", "-d", out, ...sources], {
    encoding: "utf8",
    timeout: RUN_TIMEOUT_MS,
  });
  return result(spawned, JAVADOC);
}
