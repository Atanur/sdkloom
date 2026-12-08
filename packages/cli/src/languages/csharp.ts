// C#: one netstandard2.1 project with the vendored kit; tested on each .NET SDK (8, 10, …) by a harness program generated
// for the SDK. One dotnet installation hosts several SDKs, so each test project pins its SDK with global.json and NuGet
// is switched off: nothing is downloaded.

import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { defaultNamespace, emitHarness, generateCSharp, type CSharpKit } from "@sdkloom/gen-csharp";
import { nugetPackage, purl } from "@sdkloom/packager";
import { listFiles, toPosix } from "../io.ts";
import { CSHARP_MIDDLEWARE_FILE, loadKit, lockOf, profilesOf, SDKLOOM_VERSION, type TargetBuild } from "../kits.ts";
import { printOutput } from "../packaging.ts";
import { translateAll } from "../transpiled-tests.ts";
import { nugetUpload } from "../registries.ts";
import { installed, spawnCommand, type InstalledRuntime } from "../runtimes.ts";
import { resolveToolchain } from "../toolchains.ts";
import { harnessCase, type CallOutcome, type Observation } from "../scenarios.ts";
import type { ColumnContext, LanguageModule, SuiteContext, Workspace } from "./types.ts";
import { parseLossless, stringifyLossless } from "@sdkloom/codegen";

/** Native C# tests live in <tests>/csharp/: public static methods of classes whose names end in "Tests". */
const CSHARP_TESTS = "csharp";
const RUN_TIMEOUT_MS = 600_000;
const FRAMEWORK = "netstandard2.1";
const NO_NUGET = '<?xml version="1.0" encoding="utf-8"?><configuration><packageSources><clear /></packageSources></configuration>\n';

export function loadCSharpKit(): CSharpKit {
  return loadKit("csharp", join("src", "Runtime"), ".cs", profilesOf("csharp").base);
}

function dotnetEnv(): Record<string, string | undefined> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "NODE_TEST_CONTEXT"));
  return { ...env, DOTNET_NOLOGO: "1", DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_SKIP_FIRST_TIME_EXPERIENCE: "1" };
}

/** "csharp@8" → "8". */
function versionOf(runtime: InstalledRuntime): string {
  const at = runtime.label.lastIndexOf("@");
  if (at < 0) throw new Error(`${runtime.label}: kits/csharp/versions.json must list the .NET versions to test`);
  return runtime.label.slice(at + 1);
}

/** The project file of the generated SDK, e.g. Acme.Payments.csproj. */
function projectFile(target: TargetBuild): string {
  return `${target.packageName}.csproj`;
}

/**
 * A copy of the generated SDK in the run's workspace: building it writes bin/ and obj/, which must not land in the
 * output directory (sdkloom build --check would report them).
 */
function sdkCopy(ws: Workspace, target: TargetBuild): string {
  return ws.once(`csharp-sdk:${target.name}`, () => {
    const dir = ws.path(`csharp-sdk-${target.name}`);
    target.files.forEach((text, path) => {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    });
    return join(dir, projectFile(target));
  });
}

function xmlAttribute(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
}

/** A console project on net<version>.0 that references the SDK, with its SDK version pinned and NuGet switched off. */
function consumer(dir: string, version: string, sdk: string, sources: ReadonlyMap<string, string>): string {
  mkdirSync(dir, { recursive: true });
  const project = join(dir, "App.csproj");
  writeFileSync(
    project,
    `<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net${version}.0</TargetFramework><Nullable>enable</Nullable></PropertyGroup>\n  <ItemGroup><ProjectReference Include="${xmlAttribute(toPosix(sdk))}" /></ItemGroup>\n</Project>\n`,
  );
  writeFileSync(join(dir, "global.json"), `{"sdk":{"version":"${version}.0.100","rollForward":"latestFeature"}}\n`);
  writeFileSync(join(dir, "nuget.config"), NO_NUGET);
  sources.forEach((text, path) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  });
  return project;
}

/** Builds a project into <dir>/out; in a container the paths are absolute and the image has one SDK. */
function build(runtime: InstalledRuntime, project: string): ReturnType<typeof spawnCommand> {
  return spawnCommand(runtime.command, ["build", project, "-o", join(dirname(project), "out"), "-v", "q", "-nologo"], { cwd: dirname(project), env: dotnetEnv(), timeout: RUN_TIMEOUT_MS });
}

/** The harness for one runtime, built once per run; building it checks the SDK compiles on that version. */
function harness(column: ColumnContext): string {
  const { target, runtime, ir, ws } = column;
  return ws.once(`csharp:${runtime.label}`, () => {
    const project = consumer(ws.path(`csharp-harness-${runtime.label}`), versionOf(runtime), sdkCopy(ws, target), new Map([["Program.cs", emitHarness(ir, target.module ?? "")]]));
    const built = build(runtime, project);
    if (built.status !== 0) throw new Error(`the generated C# SDK does not build with ${runtime.label}:\n${`${built.stdout}${built.stderr}`.trim()}`);
    return join(dirname(project), "out", "App.dll");
  });
}

function runHarness(column: ColumnContext, plan: unknown): unknown {
  const result = spawnCommand(column.runtime.command, [harness(column)], { input: stringifyLossless(plan), env: dotnetEnv(), timeout: RUN_TIMEOUT_MS });
  if (result.status !== 0) throw new Error(`the C# harness failed: ${`${result.stderr}`.trim().split("\n").at(-1) ?? ""}`);
  return parseLossless(result.stdout);
}

const TEST_RUNNER = `// Runs every public static method of the *Tests classes; generated by sdkloom.
using System;
using System.Linq;
using System.Reflection;
using System.Threading.Tasks;

public static class SdkloomTestRunner
{
    public static async Task<int> Main()
    {
        var tests = typeof(SdkloomTestRunner).Assembly.GetTypes()
            .Where(type => type.Name.EndsWith("Tests", StringComparison.Ordinal))
            .OrderBy(type => type.FullName, StringComparer.Ordinal)
            .SelectMany(type => type.GetMethods(BindingFlags.Public | BindingFlags.Static).Where(method => method.GetParameters().Length == 0).OrderBy(method => method.Name, StringComparer.Ordinal))
            .ToList();
        var failed = 0;
        foreach (var test in tests)
        {
            try
            {
                if (test.Invoke(null, null) is Task task)
                {
                    await task;
                }

                Console.WriteLine("ok " + test.DeclaringType!.Name + "." + test.Name);
            }
            catch (Exception error)
            {
                failed++;
                Console.WriteLine("FAIL " + test.DeclaringType!.Name + "." + test.Name + ": " + ((error as TargetInvocationException)?.InnerException ?? error));
            }
        }

        Console.WriteLine(failed == 0 ? "Ran " + tests.Count + " tests\\nOK" : failed + " of " + tests.Count + " tests failed");
        return failed == 0 ? 0 : 1;
    }
}
`;

/** Builds a test project from sources and runs its tests on every runtime; `title` names the run in the output. */
function runTests(suite: SuiteContext, runtimes: readonly InstalledRuntime[], title: string, directory: string, sources: ReadonlyMap<string, string>): boolean {
  const { target, ws, io } = suite;
  return runtimes
    .map((runtime) => {
      io.out(`${title} on ${runtime.label}`);
      const project = consumer(ws.path(`${directory}-${runtime.label}`), versionOf(runtime), sdkCopy(ws, target), sources);
      const built = build(runtime, project);
      if (built.status !== 0) {
        printOutput(`${built.stdout}${built.stderr}`, io.out);
        return false;
      }
      const run = spawnCommand(runtime.command, [join(dirname(project), "out", "App.dll")], { env: dotnetEnv(), timeout: RUN_TIMEOUT_MS });
      printOutput(`${run.stdout}${run.stderr}`, io.out);
      return run.status === 0;
    })
    .every(Boolean);
}

function nativeTests(suite: SuiteContext, runtimes: readonly InstalledRuntime[]): boolean {
  const { root, dir, io } = suite;
  const testDir = join(root, dir, CSHARP_TESTS);
  const tests = listFiles(testDir).filter((path) => path.endsWith(".cs"));
  if (tests.length === 0) {
    io.out(`no C# tests in ${toPosix(join(dir, CSHARP_TESTS))}/`);
    return true;
  }
  const sources = new Map([["SdkloomTestRunner.cs", TEST_RUNNER], ...tests.map((path): [string, string] => [join("tests", path), readFileSync(join(testDir, path), "utf8")])]);
  return runTests(suite, runtimes, "C# tests", "csharp-tests", sources);
}

/** tests/*.test.ts translated to C#: a project of its own, with the same runner as the native tests. */
function transpiledTests(suite: SuiteContext, runtimes: readonly InstalledRuntime[]): boolean {
  const { root, dir, ir, target, io } = suite;
  const results = translateAll(root, dir, ir, target, { language: "csharp", namespace: target.module ?? "" }, io);
  if (results.length === 0) return true;
  const sources = new Map([["SdkloomTestRunner.cs", TEST_RUNNER], ...results.map((result): [string, string] => [join("tests", result.path), result.code])]);
  return runTests(suite, runtimes, "transpiled tests", "csharp-transpiled", sources);
}

/**
 * Compiles the SDK's library deterministically. The bytes depend on the compiler too, so the oldest tested .NET SDK that
 * is installed builds it: the same sources and the same SDK give the same package.
 */
function compileLibrary(target: TargetBuild, workspace: string): { readonly library: Uint8Array; readonly documentation?: Uint8Array } {
  const versions = profilesOf("csharp").base.test;
  const found = versions.map((version) => resolveToolchain("csharp", version)).find((toolchain) => toolchain !== undefined);
  const dotnet = found?.command ?? "dotnet";
  mkdirSync(workspace, { recursive: true });
  // The compiler sees resolved paths (/private/var/… on macOS), so PathMap must name the real directory.
  const dir = join(realpathSync(workspace), "csharp");
  target.files.forEach((text, path) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  });
  writeFileSync(join(dir, "nuget.config"), NO_NUGET);
  if (found !== undefined) writeFileSync(join(dir, "global.json"), `{"sdk":{"version":"${found.version}.0.100","rollForward":"latestFeature"}}\n`);
  const out = join(realpathSync(workspace), "csharp-out");
  const args = ["build", join(dir, projectFile(target)), "-c", "Release", "-o", out, "-v", "q", "-nologo", "-p:ContinuousIntegrationBuild=true", "-p:Deterministic=true", `-p:PathMap=${dir}=/_/`];
  const built = spawnCommand([dotnet], args, { cwd: dir, env: dotnetEnv(), timeout: RUN_TIMEOUT_MS });
  if (built.status !== 0) throw new Error(`the generated C# SDK does not build:\n${`${built.stdout}${built.stderr}`.trim()}`);
  const library = new Uint8Array(readFileSync(join(out, `${target.packageName}.dll`)));
  const documentation = join(out, `${target.packageName}.xml`);
  return existsSync(documentation) ? { library, documentation: new Uint8Array(readFileSync(documentation)) } : { library };
}

function dotnetInstallations(): string[] {
  return [
    ...(process.env["DOTNET_ROOT"] === undefined ? [] : [join(process.env["DOTNET_ROOT"], "dotnet")]),
    join(homedir(), ".dotnet", "dotnet"),
    "/usr/local/share/dotnet/dotnet",
    "/usr/share/dotnet/dotnet",
    "dotnet",
  ].filter((path) => path === "dotnet" || existsSync(path));
}

export const csharpLanguage: LanguageModule = {
  language: "csharp",
  toolchain: {
    variable: "SDKLOOM_DOTNET",
    versionArgs: ["--list-sdks"],
    parseVersion: (output) => /^(\d+\.\d+\.\d+)/m.exec(output)?.[1],
    parseVersions: (output) => [...output.matchAll(/^(\d+\.\d+\.\d+)/gm)].map((match) => match[1] ?? ""),
    candidates: () => dotnetInstallations(),
    executable: (candidate) => candidate,
    fallback: "dotnet",
    image: (version) => `mcr.microsoft.com/dotnet/sdk:${version}.0`,
    tool: "dotnet",
  },

  build: ({ project, ir, middlewareSources, logicSources }) => {
    const target = project.config.targets.csharp;
    if (target === undefined) return [];
    const kit = loadCSharpKit();
    const middlewarePath = join(project.root, CSHARP_MIDDLEWARE_FILE);
    const namespace = target.namespace ?? defaultNamespace(target.package);
    const output = generateCSharp({
      ir,
      middlewareSources,
      logicSources,
      kit,
      packageId: target.package,
      namespace,
      version: project.config.version,
      sdkloomVersion: SDKLOOM_VERSION,
      source: project.config.source,
      ...(project.config.publish?.license === undefined ? {} : { license: project.config.publish.license }),
      ...(existsSync(middlewarePath) ? { middleware: readFileSync(middlewarePath, "utf8") } : {}),
    });
    const built: TargetBuild = {
      language: "csharp",
      name: "csharp",
      profile: profilesOf("csharp").base,
      packageName: target.package,
      outDir: target.outDir ?? "generated/csharp",
      files: output.files,
      lockFile: lockOf("csharp", ir, kit, output),
      module: namespace,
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
  testFile: /(^|\/)csharp\/.*\.cs$/,

  pack: (project, target, metadata, workspace) => {
    const version = project.config.version;
    const compiled = compileLibrary(target, workspace);
    const artifact = nugetPackage({ id: target.packageName, version, framework: FRAMEWORK, ...compiled, readme: target.files.get("README.md") ?? "" }, metadata);
    return { target, artifact, name: target.packageName, purl: purl("csharp", target.packageName, version), upload: nugetUpload(artifact, target.packageName, version) };
  },
};
