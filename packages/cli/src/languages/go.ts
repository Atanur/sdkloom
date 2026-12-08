// Go: one module with the SDK package, the vendored kit and a mock package; tested with each Go toolchain by a typed
// harness program generated for the SDK.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { defaultPackage, emitHarness, generateGo, type GoKit } from "@sdkloom/gen-go";
import { goModule, purl } from "@sdkloom/packager";
import { listFiles, toPosix } from "../io.ts";
import { GO_MIDDLEWARE_FILE, loadKit, lockOf, profilesOf, SDKLOOM_VERSION, type TargetBuild } from "../kits.ts";
import { printOutput } from "../packaging.ts";
import { translateAll, writeTranslated } from "../transpiled-tests.ts";
import { installed, spawnCommand, type InstalledRuntime } from "../runtimes.ts";
import { harnessCase, type CallOutcome, type Observation } from "../scenarios.ts";
import type { ColumnContext, LanguageModule, SuiteContext } from "./types.ts";
import { parseLossless, stringifyLossless } from "@sdkloom/codegen";

/** Native Go tests live in <tests>/go/. */
const GO_TESTS = "go";
const RUN_TIMEOUT_MS = 300_000;

export function loadGoKit(): GoKit {
  return loadKit("go", join("src", "sdkruntime"), ".go", profilesOf("go").base);
}

/** Go must not download a newer toolchain, fetch modules or pick up a workspace: the SDK has no dependencies. */
function goEnv(): Record<string, string | undefined> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "NODE_TEST_CONTEXT"));
  return { ...env, GOTOOLCHAIN: "local", GOFLAGS: "-mod=mod", GOPROXY: "off", GOWORK: "off" };
}

function packageOf(target: TargetBuild): string {
  return /^package (\w+)$/m.exec(target.files.get("client.go") ?? "")?.[1] ?? defaultPackage(target.module ?? "");
}

/**
 * The version a consumer requires before replacing the module with its directory. Go checks it against the path:
 * a module path ending in /v2 or later needs that major version (https://go.dev/ref/mod#major-version-suffixes).
 */
export function placeholderVersion(module: string): string {
  const major = /\/v(\d+)$/.exec(module)?.[1];
  return major !== undefined && Number(major) >= 2 ? `v${major}.0.0` : "v0.0.0";
}

/** A module that uses the generated SDK from its output directory. */
function consumer(dir: string, name: string, root: string, target: TargetBuild, insideModule = false): void {
  mkdirSync(dir, { recursive: true });
  // The kit is internal to the SDK's module, and Go decides that by import path: a consumer that needs the kit (the harness and
  // the transpiled tests) is named below the SDK's module path, while one that stands for an application (native tests) is not.
  const path = insideModule ? `${target.module ?? ""}/${name}` : name;
  writeFileSync(join(dir, "go.mod"), `module ${path}\n\ngo 1.18\n\nrequire ${target.module ?? ""} ${placeholderVersion(target.module ?? "")}\n\nreplace ${target.module ?? ""} => ${JSON.stringify(toPosix(join(root, target.outDir)))}\n`);
}

/** The harness binary for one runtime, built once per run; Go checks the SDK compiles on that version on the way. */
function harness(column: ColumnContext): readonly string[] {
  const { root, target, runtime, ir, ws } = column;
  return ws.once(`go:${runtime.label}`, () => {
    const dir = ws.path(`go-harness-${runtime.label}`);
    consumer(dir, "sdkloomharness", root, target, true);
    writeFileSync(join(dir, "main.go"), emitHarness(ir, target.module ?? "", packageOf(target)));
    const binary = join(dir, "harness");
    const built = spawnCommand(runtime.command, ["build", "-o", binary, "."], { cwd: dir, env: goEnv(), timeout: RUN_TIMEOUT_MS });
    if (built.status !== 0) throw new Error(`the generated Go SDK does not build with ${runtime.label}:\n${`${built.stdout}${built.stderr}`.trim()}`);
    // Built in a container, the binary is for the container's platform: run it there, in place of the go tool.
    return runtime.image === undefined ? [binary] : [...runtime.command.slice(0, -1), binary];
  });
}

function runHarness(column: ColumnContext, plan: unknown): unknown {
  const result = spawnCommand(harness(column), [], { input: stringifyLossless(plan), timeout: RUN_TIMEOUT_MS });
  if (result.status !== 0) throw new Error(`the Go harness failed: ${`${result.stderr}`.trim().split("\n").at(-1) ?? ""}`);
  return parseLossless(result.stdout);
}

function nativeTests(suite: SuiteContext, runtimes: readonly InstalledRuntime[]): boolean {
  const { root, dir, target, ws, io } = suite;
  const testDir = join(root, dir, GO_TESTS);
  const tests = listFiles(testDir).filter((path) => path.endsWith("_test.go"));
  if (tests.length === 0) {
    io.out(`no Go tests in ${toPosix(join(dir, GO_TESTS))}/`);
    return true;
  }
  const module = ws.path("go-tests");
  consumer(module, "sdkloomtests", root, target);
  listFiles(testDir).forEach((path) => {
    mkdirSync(join(module, path, ".."), { recursive: true });
    writeFileSync(join(module, path), readFileSync(join(testDir, path)));
  });
  return runtimes
    .map((runtime) => {
      io.out(`Go tests on ${runtime.label}`);
      const run = spawnCommand(runtime.command, ["test", "./..."], { cwd: module, env: goEnv(), timeout: RUN_TIMEOUT_MS });
      printOutput(`${run.stdout}${run.stderr}`, io.out);
      return run.status === 0;
    })
    .every(Boolean);
}

/** tests/*.test.ts translated to Go: a module of its own, so the native tests and these never share a package. */
function transpiledTests(suite: SuiteContext, runtimes: readonly InstalledRuntime[]): boolean {
  const { root, dir, ir, target, ws, io } = suite;
  const results = translateAll(root, dir, ir, target, { language: "go", module: target.module ?? "", packageName: packageOf(target) }, io);
  if (results.length === 0) return true;
  const module = ws.path("go-transpiled");
  consumer(module, "sdkloomtranspiled", root, target, true);
  writeTranslated(module, results);
  return runtimes
    .map((runtime) => {
      io.out(`transpiled tests on ${runtime.label}`);
      const run = spawnCommand(runtime.command, ["test", "./..."], { cwd: module, env: goEnv(), timeout: RUN_TIMEOUT_MS });
      printOutput(`${run.stdout}${run.stderr}`, io.out);
      return run.status === 0;
    })
    .every(Boolean);
}

function children(dir: string): string[] {
  return existsSync(dir) ? readdirSync(dir).map((name) => join(dir, name)) : [];
}

export const goLanguage: LanguageModule = {
  language: "go",
  toolchain: {
    variable: "SDKLOOM_GO",
    versionArgs: ["version"],
    parseVersion: (output) => /go version go(\d+\.\d+(?:\.\d+)?)/.exec(output)?.[1],
    candidates: (version) => [
      // golang.org/dl downloads land in ~/sdk/go<version>.
      ...children(join(homedir(), "sdk"))
        .filter((path) => path.split("/").at(-1)?.startsWith(`go${version}`) === true)
        .map((path) => join(path, "bin", "go")),
      "go",
      "/usr/local/go/bin/go",
    ],
    executable: (candidate) => candidate,
    fallback: "go",
    image: (version) => `golang:${version}`,
    tool: "go",
  },

  build: ({ project, ir, middlewareSources, logicSources }) => {
    const target = project.config.targets.go;
    if (target === undefined) return [];
    const kit = loadGoKit();
    const middlewarePath = join(project.root, GO_MIDDLEWARE_FILE);
    const output = generateGo({
      ir,
      middlewareSources,
      logicSources,
      kit,
      module: target.module,
      packageName: target.package ?? defaultPackage(target.module),
      version: project.config.version,
      sdkloomVersion: SDKLOOM_VERSION,
      source: project.config.source,
      ...(existsSync(middlewarePath) ? { middleware: readFileSync(middlewarePath, "utf8") } : {}),
    });
    const built: TargetBuild = {
      language: "go",
      name: "go",
      profile: profilesOf("go").base,
      packageName: target.module,
      outDir: target.outDir ?? "generated/go",
      files: output.files,
      lockFile: lockOf("go", ir, kit, output),
      module: target.module,
    };
    return [built];
  },

  observe: (column, scenarios) => {
    const cases = scenarios.map(harnessCase);
    const reported = runHarness(column, { mode: "scenarios", cases }) as (Observation & { readonly id: string })[];
    return new Map(reported.map(({ id, ...observation }) => [id, observation]));
  },
  roundTrip: (column, samples) => {
    const reported = runHarness(column, { mode: "roundtrip", cases: samples.map(({ id, type, value }) => ({ id, type, value })) }) as { id: string; outcome: CallOutcome }[];
    return new Map(reported.map((entry) => [entry.id, entry.outcome]));
  },

  authorTests: (suite) => {
    const native = nativeTests(suite, installed(suite.runtimes));
    return transpiledTests(suite, installed(suite.runtimes)) && native;
  },
  testFile: /_test\.go$/,

  pack: (project, target) => {
    const version = project.config.version;
    const module = target.module ?? "";
    const artifact = goModule(new Map(target.files), module, version);
    return {
      target,
      artifact,
      name: module,
      purl: purl("go", module, version),
      upload: {
        language: "go",
        registry: "https://proxy.golang.org",
        tokenVariable: "",
        send: () => Promise.reject(new Error("Go modules are published with a git tag")),
        manual: `Go modules are not uploaded: commit ${target.outDir} to the repository of ${module} and push the tag v${version}; the module proxy then serves ${artifact.fileName}`,
      },
    };
  },
};
