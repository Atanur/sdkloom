// Rust: one crate with the vendored kit as its runtime module and typed mocks; tested with each Rust toolchain by a
// harness program generated for the SDK. Toolchains come from rustup (~/.rustup/toolchains/<version>-<host>).

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { emitHarness, generateRust, kitFor, libraryName, type RustKit } from "@sdkloom/gen-rust";
import { purl, rustCrate } from "@sdkloom/packager";
import { listFiles, toPosix } from "../io.ts";
import { loadKit, lockOf, profilesOf, RUST_MIDDLEWARE_FILE, SDKLOOM_VERSION, type TargetBuild } from "../kits.ts";
import { printOutput } from "../packaging.ts";
import { translateAll, writeTranslated } from "../transpiled-tests.ts";
import { cratesUpload } from "../registries.ts";
import { installed, spawnCommand, type InstalledRuntime } from "../runtimes.ts";
import { harnessCase, type CallOutcome, type Observation } from "../scenarios.ts";
import type { ColumnContext, LanguageModule, SuiteContext } from "./types.ts";
import { parseLossless, stringifyLossless } from "@sdkloom/codegen";

/** Native Rust tests live in <tests>/rust/ and run as the integration tests of a crate that uses the SDK. */
const RUST_TESTS = "rust";
const RUN_TIMEOUT_MS = 600_000;

export function loadRustKit(): RustKit {
  return loadKit("rust", join("src", "runtime"), ".rs", profilesOf("rust").base);
}

/**
 * Cargo must not touch the network (the SDK has no dependencies), and a cargo taken from a rustup toolchain directory
 * must use that toolchain's rustc rather than the rustup proxy on PATH.
 */
export function cargoEnv(command: readonly string[]): Record<string, string | undefined> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "NODE_TEST_CONTEXT" && key !== "RUSTUP_TOOLCHAIN"));
  const cargo = command[0] ?? "";
  const rustc = join(dirname(cargo), "rustc");
  return { ...env, CARGO_NET_OFFLINE: "true", ...(command.length === 1 && isAbsolute(cargo) && basename(cargo) === "cargo" && existsSync(rustc) ? { RUSTC: rustc } : {}) };
}

/** A crate that uses the generated SDK from its output directory. */
function consumer(dir: string, name: string, root: string, target: TargetBuild, main?: string): string {
  mkdirSync(join(dir, "src"), { recursive: true });
  const manifest = join(dir, "Cargo.toml");
  writeFileSync(manifest, `[package]\nname = "${name}"\nversion = "0.0.0"\nedition = "2021"\npublish = false\n\n[dependencies]\n${target.packageName} = { path = ${JSON.stringify(toPosix(join(root, target.outDir)))} }\n\n[workspace]\n`);
  writeFileSync(join(dir, "src", main === undefined ? "lib.rs" : "main.rs"), main ?? "");
  return manifest;
}

function cargo(runtime: InstalledRuntime, args: readonly string[], manifest: string, input?: string): ReturnType<typeof spawnCommand> {
  const targetDir = join(dirname(manifest), "target");
  return spawnCommand(runtime.command, [...args, "--offline", "--quiet", "--manifest-path", manifest, "--target-dir", targetDir], {
    env: cargoEnv(runtime.command),
    timeout: RUN_TIMEOUT_MS,
    ...(input === undefined ? {} : { input }),
  });
}

/** The harness crate for one runtime, built once per run; building it checks the SDK compiles on that version. */
function harness(column: ColumnContext): string {
  const { root, target, runtime, ir, ws } = column;
  return ws.once(`rust:${runtime.label}`, () => {
    const manifest = consumer(ws.path(`rust-harness-${runtime.label}`), "sdkloom-harness", root, target, emitHarness(ir, libraryName(target.packageName), { async: target.async === true }));
    const built = cargo(runtime, ["build"], manifest);
    if (built.status !== 0) throw new Error(`the generated Rust SDK does not build with ${runtime.label}:\n${`${built.stdout}${built.stderr}`.trim()}`);
    return manifest;
  });
}

function runHarness(column: ColumnContext, plan: unknown): unknown {
  const result = cargo(column.runtime, ["run"], harness(column), stringifyLossless(plan));
  if (result.status !== 0) throw new Error(`the Rust harness failed: ${`${result.stderr}`.trim().split("\n").at(-1) ?? ""}`);
  return parseLossless(result.stdout);
}

function nativeTests(suite: SuiteContext, runtimes: readonly InstalledRuntime[]): boolean {
  const { root, dir, target, ws, io } = suite;
  const testDir = join(root, dir, RUST_TESTS);
  const tests = listFiles(testDir).filter((path) => path.endsWith(".rs"));
  if (tests.length === 0) {
    io.out(`no Rust tests in ${toPosix(join(dir, RUST_TESTS))}/`);
    return true;
  }
  const crate = ws.path("rust-tests");
  const manifest = consumer(crate, "sdkloom-tests", root, target);
  tests.forEach((path) => {
    mkdirSync(join(crate, "tests", path, ".."), { recursive: true });
    writeFileSync(join(crate, "tests", path), readFileSync(join(testDir, path)));
  });
  return runtimes
    .map((runtime) => {
      io.out(`Rust tests on ${runtime.label}`);
      const run = cargo(runtime, ["test"], manifest);
      printOutput(`${run.stdout}${run.stderr}`, io.out);
      return run.status === 0;
    })
    .every(Boolean);
}

/** tests/*.test.ts translated to Rust: an integration test of a crate of its own, apart from the native tests. */
function transpiledTests(suite: SuiteContext, runtimes: readonly InstalledRuntime[]): boolean {
  const { root, dir, ir, target, ws, io } = suite;
  const results = translateAll(root, dir, ir, target, { language: "rust", crate: libraryName(target.packageName) }, io);
  if (results.length === 0) return true;
  const crate = ws.path("rust-transpiled");
  const manifest = consumer(crate, "sdkloom-transpiled", root, target);
  writeTranslated(crate, results);
  return runtimes
    .map((runtime) => {
      io.out(`transpiled tests on ${runtime.label}`);
      const run = cargo(runtime, ["test"], manifest);
      printOutput(`${run.stdout}${run.stderr}`, io.out);
      return run.status === 0;
    })
    .every(Boolean);
}

/** rustup toolchain directories for a version: "1.70" matches 1.70-<host> and 1.70.0-<host>; stable matches any. */
function toolchainDirs(version: string): string[] {
  const dir = join(process.env["RUSTUP_HOME"] ?? join(homedir(), ".rustup"), "toolchains");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.startsWith(`${version}-`) || name.startsWith(`${version}.`) || name.startsWith("stable-"))
    .sort()
    .map((name) => join(dir, name));
}

export const rustLanguage: LanguageModule = {
  language: "rust",
  toolchain: {
    variable: "SDKLOOM_CARGO",
    versionArgs: ["--version"],
    parseVersion: (output) => /cargo (\d+\.\d+\.\d+)/.exec(output)?.[1],
    candidates: (version) => [...toolchainDirs(version), "cargo"],
    executable: (candidate) => (existsSync(join(candidate, "bin", "cargo")) ? join(candidate, "bin", "cargo") : candidate),
    fallback: "cargo",
    image: (version) => `rust:${version}`,
    tool: "cargo",
  },

  build: ({ project, ir, middlewareSources, logicSources }) => {
    const target = project.config.targets.rust;
    if (target === undefined) return [];
    const asynchronous = target.async === true;
    const kit = kitFor(loadRustKit(), asynchronous);
    const middlewarePath = join(project.root, RUST_MIDDLEWARE_FILE);
    const output = generateRust({
      ir,
      middlewareSources,
      logicSources,
      kit,
      crateName: target.crate,
      async: asynchronous,
      version: project.config.version,
      sdkloomVersion: SDKLOOM_VERSION,
      source: project.config.source,
      ...(project.config.publish?.license === undefined ? {} : { license: project.config.publish.license }),
      ...(existsSync(middlewarePath) ? { middleware: readFileSync(middlewarePath, "utf8") } : {}),
    });
    const built: TargetBuild = {
      language: "rust",
      name: "rust",
      profile: profilesOf("rust").base,
      packageName: target.crate,
      outDir: target.outDir ?? "generated/rust",
      files: output.files,
      lockFile: lockOf("rust", ir, kit, output),
      ...(asynchronous ? { async: true } : {}),
      module: libraryName(target.crate),
    };
    return [built];
  },

  observe: (column, scenarios) => {
    const cases = scenarios.map((scenario) => (column.mode === "async" ? { ...harnessCase(scenario), async: true } : harnessCase(scenario)));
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
  testFile: /\/rust\/.*\.rs$|^rust\/.*\.rs$/,

  pack: (project, target, metadata) => {
    const version = project.config.version;
    const artifact = rustCrate(new Map(target.files), target.packageName, version, metadata);
    const rustVersion = /^rust-version = "([^"]+)"$/m.exec(target.files.get("Cargo.toml") ?? "")?.[1];
    return {
      target,
      artifact,
      name: target.packageName,
      purl: purl("rust", target.packageName, version),
      upload: cratesUpload(artifact, {
        name: target.packageName,
        vers: version,
        ...(metadata.description === undefined ? {} : { description: metadata.description }),
        ...(metadata.license === undefined ? {} : { license: metadata.license }),
        ...(metadata.homepage === undefined ? {} : { homepage: metadata.homepage }),
        ...(metadata.repository === undefined ? {} : { repository: metadata.repository }),
        ...(metadata.authors === undefined ? {} : { authors: metadata.authors }),
        ...(rustVersion === undefined ? {} : { rust_version: rustVersion }),
        readme: target.files.get("README.md") ?? "",
      }),
    };
  },
};
