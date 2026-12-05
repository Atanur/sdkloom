// Java: the default artifact for 11+ and the jdk8 variant, compiled for the release of their kit line and run on each JDK.

import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { generateJava, type JavaKit } from "@sdkloom/gen-java";
import { mavenBundle, mavenFiles, purl } from "@sdkloom/packager";
import { listFiles, toPosix } from "../io.ts";
import { className, compileJava, JAVA, JAVA_RELEASE, javadoc, javaIn, javaSources, runJava } from "../java.ts";
import { JAVA_MIDDLEWARE_FILE, JAVA_RUNTIME, loadKit, lockOf, profilesOf, SDKLOOM_VERSION, variantProfile, withVariants, type TargetBuild } from "../kits.ts";
import { printOutput, readTree, sign } from "../packaging.ts";
import type { KitProfile } from "../profiles.ts";
import { centralUpload } from "../registries.ts";
import { installed, type InstalledRuntime } from "../runtimes.ts";
import { observeJava, roundTripJava } from "../scenarios-java.ts";
import { runTranspiledJava } from "../transpiled-tests.ts";
import type { ColumnContext, LanguageModule, SuiteContext, Workspace } from "./types.ts";

/** Native Java tests live in <tests>/java/. */
const JAVA_TESTS = "java";

export function loadJavaKit(profile: KitProfile = profilesOf("java").base): JavaKit {
  return { ...loadKit("java", JAVA_RUNTIME, ".java", profile), release: profile.strategies["release"] ?? "11", transport: profile.strategies["transport"] ?? "JdkTransport" };
}

function releaseOf(target: TargetBuild): string {
  return target.profile.strategies["release"] ?? JAVA_RELEASE;
}

function children(dir: string): string[] {
  return existsSync(dir) ? readdirSync(dir).map((name) => join(dir, name)) : [];
}

/** The SDK's classes, compiled once per run for the target's release; undefined (with the output printed) when it does not compile. */
function classes(root: string, target: TargetBuild, ws: Workspace, out: (line: string) => void): string | undefined {
  return ws.once(`java:${target.name}`, () => {
    const dir = ws.path(`${target.name}-classes`);
    const result = compileJava(javaSources(join(root, target.outDir, "src", "main", "java")), dir, [], releaseOf(target));
    if (!result.ok) out(`the generated Java SDK (${target.name}) does not compile:\n${result.output.trimEnd()}`);
    return result.ok ? dir : undefined;
  });
}

function compiled(column: ColumnContext): string | undefined {
  return classes(column.root, column.target, column.ws, column.io.out);
}

function nativeTests(suite: SuiteContext, sdk: string, runtimes: readonly InstalledRuntime[]): boolean {
  const { root, dir, target, ws, io } = suite;
  const testDir = join(root, dir, JAVA_TESTS);
  const tests = listFiles(testDir).filter((path) => path.endsWith("Test.java"));
  if (tests.length === 0) {
    io.out(`no Java tests in ${toPosix(join(dir, JAVA_TESTS))}/`);
    return true;
  }
  const built = compileJava(javaSources(testDir), ws.path("tests"), [sdk]);
  if (!built.ok) {
    printOutput(built.output, io.out);
    return false;
  }
  return runtimes
    .map((runtime) => {
      io.out(`Java tests on ${runtime.label}`);
      const run = runJava([sdk, ws.path("tests")], `${target.module ?? ""}.runtime.TestRunner`, tests.map(className), undefined, runtime.command);
      printOutput(run.output, io.out);
      return run.ok;
    })
    .every(Boolean);
}

export const java: LanguageModule = {
  language: "java",
  toolchain: {
    variable: "SDKLOOM_JAVA_HOME",
    versionArgs: ["-version"],
    parseVersion: (output) => {
      const quoted = /version "([^"]+)"/.exec(output)?.[1];
      if (quoted === undefined) return undefined;
      const legacy = /^1\.(\d+)\.(\d+)(?:_(\d+))?/.exec(quoted);
      return legacy === null ? quoted.split(/[-+]/)[0] : `${legacy[1]}.${legacy[2]}.${legacy[3] ?? "0"}`;
    },
    candidates: () => [
      ...children(join(homedir(), ".sdkman", "candidates", "java")).filter((path) => !path.endsWith("current")),
      ...children("/Library/Java/JavaVirtualMachines").map((path) => join(path, "Contents", "Home")),
      ...children("/usr/lib/jvm"),
      ...(process.env["JAVA_HOME"] === undefined ? [] : [process.env["JAVA_HOME"] ?? ""]),
    ],
    executable: javaIn,
    fallback: JAVA,
    image: (version) => `eclipse-temurin:${version}-jdk`,
    tool: "java",
  },

  build: ({ project, ir, middlewareSources, logicSources }) => {
    const target = project.config.targets.java;
    if (target === undefined) return [];
    const middlewarePath = join(project.root, JAVA_MIDDLEWARE_FILE);
    const middleware = existsSync(middlewarePath) ? readFileSync(middlewarePath, "utf8") : undefined;
    const segments = target.package.split(".");
    const groupId = target.groupId ?? (segments.slice(0, -1).join(".") || target.package);
    const baseArtifact = target.artifactId ?? segments.at(-1) ?? target.package;
    return withVariants(target.variants, (variant): TargetBuild => {
      const profile = variant === undefined ? profilesOf("java").base : variantProfile("java", variant);
      const kit = loadJavaKit(profile);
      const settings = variant === undefined ? undefined : target.variants?.[variant];
      const artifactId = variant === undefined ? baseArtifact : (settings?.artifactId ?? `${baseArtifact}-${variant}`);
      const output = generateJava({
        ir,
        middlewareSources,
        logicSources,
        kit,
        javaPackage: target.package,
        groupId,
        artifactId,
        version: project.config.version,
        sdkloomVersion: SDKLOOM_VERSION,
        source: project.config.source,
        ...(middleware === undefined ? {} : { middleware }),
      });
      const outDir = target.outDir ?? "generated/java";
      return {
        language: "java",
        name: variant === undefined ? "java" : `java-${variant}`,
        profile,
        packageName: `${groupId}:${artifactId}`,
        outDir: variant === undefined ? outDir : (settings?.outDir ?? `${outDir}-${variant}`),
        files: output.files,
        lockFile: lockOf("java", ir, kit, output),
        module: target.package,
      };
    });
  },

  observe: (column, scenarios) => {
    const sdk = compiled(column);
    const release = releaseOf(column.target);
    return sdk === undefined ? new Map() : observeJava(column.runtime.command, sdk, column.ws.path(`harness-${release}`), column.target.module ?? "", column.ir, scenarios, release);
  },
  roundTrip: (column, samples) => {
    const sdk = compiled(column);
    const release = releaseOf(column.target);
    return sdk === undefined ? new Map() : roundTripJava(column.runtime.command, sdk, column.ws.path(`schema-${release}`), column.target.module ?? "", samples, release);
  },

  /** A variant differs only in its transport, which scenarios cover; Java test code needs Java 11, so it runs on the default artifact. */
  authorTests: (suite) => {
    const { target, io } = suite;
    if (target.name !== "java") {
      io.out(`${target.name}: author tests run on the default package; scenarios and round-trips ran on ${target.name}`);
      return true;
    }
    const sdk = classes(suite.root, target, suite.ws, io.out);
    if (sdk === undefined) return false;
    const native = nativeTests(suite, sdk, installed(suite.runtimes));
    return runTranspiledJava(suite.root, suite.dir, suite.ir, target, { sdk, compile: () => true }, suite.ws.path("java"), suite.runtimes, io) && native;
  },
  testFile: /Test\.java$/,

  pack: (project, target, metadata, workspace) => {
    const version = project.config.version;
    const javaPackage = target.module ?? "";
    const [groupId = "", artifactId = ""] = target.packageName.split(":");
    const release = releaseOf(target);
    const sourceRoot = join(project.root, target.outDir, "src", "main", "java");
    const classDir = join(workspace, "classes");
    const built = compileJava(javaSources(sourceRoot), classDir, [], release);
    if (!built.ok) throw new Error(`the generated Java SDK does not compile:\n${built.output}`);
    const docs = join(workspace, "javadoc");
    const documented = javadoc(javaSources(sourceRoot), docs, release);
    if (!documented.ok) throw new Error(`javadoc failed:\n${documented.output}`);
    const input = {
      groupId,
      artifactId,
      version,
      javaPackage,
      pom: target.files.get("pom.xml") ?? "",
      classes: readTree(classDir, (path) => path.endsWith(".class")),
      sources: new Map([...readTree(sourceRoot, (path) => path.endsWith(".java"))].map(([path, bytes]): [string, string] => [path, new TextDecoder().decode(bytes)])),
      javadoc: readTree(docs, (path) => /\.(html|css|js|png|svg)$/.test(path)),
    };
    const signingDir = join(workspace, "signing");
    mkdirSync(signingDir, { recursive: true });
    const signatures = sign(mavenFiles(input, metadata), signingDir);
    const artifact = mavenBundle({ ...input, ...(signatures === undefined ? {} : { signatures }) }, metadata);
    return { target, artifact, upload: centralUpload(artifact, `${groupId}:${artifactId}:${version}`), name: `${groupId}:${artifactId}`, purl: purl("java", artifactId, version, groupId) };
  },
};
