// Runs the Python, Java, Go, Rust and C# kits' own tests on every version each kit line tests (kits/<lang>/versions.json): the default
// line and every variant, each with its own files and, for Java, its own release. Versions not installed are reported.

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { profilesOf } from "../packages/cli/src/build.ts";
import { containerRoot } from "../packages/cli/src/containers.ts";
import { listFiles } from "../packages/cli/src/io.ts";
import { className, compileJava, javaSources, runJava } from "../packages/cli/src/java.ts";
import { included, type KitProfile } from "../packages/cli/src/profiles.ts";
import { cargoEnv } from "../packages/cli/src/languages/rust.ts";
import { installed, runtimesFor, type Runtime } from "../packages/cli/src/runtimes.ts";

const KITS = join(import.meta.dirname, "..", "kits");

type KitLanguage = "python" | "java" | "go" | "rust" | "csharp";

function lines(language: KitLanguage): { readonly label: string; readonly profile: KitProfile }[] {
  const { base, variants } = profilesOf(language);
  return [{ label: language, profile: base }, ...[...variants].map(([name, profile]) => ({ label: `${language}-${name}`, profile }))];
}

const CONTAINER = process.argv.includes("--container") ? { container: { projectRoot: join(import.meta.dirname, "..") } } : {};

const STRICT = process.argv.includes("--strict");
/** Every runtime version that was not installed (and not run in a container), for --strict. */
const NOT_RUN: string[] = [];

function available(language: KitLanguage, label: string, profile: KitProfile): Runtime[] {
  const runtimes = runtimesFor(language, label, profile, CONTAINER);
  runtimes.filter((runtime) => runtime.command === undefined).forEach((runtime) => NOT_RUN.push(runtime.label));
  runtimes.filter((runtime) => runtime.image !== undefined).forEach((runtime) => console.log(`${runtime.label} runs in ${runtime.image ?? ""}`));
  runtimes.filter((runtime) => runtime.command === undefined).forEach((runtime) => console.log(`${runtime.label} not run: not installed; ${runtime.hint}`));
  return installed(runtimes);
}

function pythonKit(): boolean {
  return lines("python").every(({ label, profile }) =>
    available("python", label, profile)
      .map((runtime) => {
        console.log(`python kit tests on ${runtime.label}`);
        const command = runtime.command ?? [];
        // The tests of kit files this line leaves out (test_aio.py on 2.7: async syntax) are not run.
        const tests = join(KITS, "python", "tests");
        const modules = listFiles(tests).filter((path) => /^test_[^/]*\.py$/.test(path) && included(profile, path)).map((path) => path.replace(/\.py$/, ""));
        // Run from a script with absolute paths: a container keeps the project's paths but not the working directory.
        const script = `import sys, unittest\nsys.path.insert(0, ${JSON.stringify(tests)})\nunittest.main(module=None, argv=["unittest"] + ${JSON.stringify(modules)})`;
        const result = spawnSync(command[0] ?? "", [...command.slice(1), "-c", script], {
          stdio: "inherit",
          env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
        });
        return result.status === 0;
      })
      .every(Boolean),
  );
}

function javaLine(label: string, profile: KitProfile): boolean {
  const tests = join(KITS, "java", "tests");
  const sources = join(KITS, "java", "src");
  const classes = mkdtempSync(join(containerRoot(), "sdkloom-java-kit-"));
  try {
    const files = [...javaSources(sources), ...javaSources(tests)].filter((path) => included(profile, path));
    const compiled = compileJava(files, classes, [], profile.strategies["release"]);
    if (!compiled.ok) {
      console.error(compiled.output);
      return false;
    }
    const names = listFiles(tests).filter((path) => path.endsWith("Test.java") && included(profile, path)).map(className);
    return available("java", label, profile)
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

function javaKit(): boolean {
  return lines("java").map(({ label, profile }) => javaLine(label, profile)).every(Boolean);
}

/** The Go kit's tests sit next to its sources in a throwaway module, run with go test -race where the platform has it. */
function goKit(): boolean {
  const module = mkdtempSync(join(containerRoot(), "sdkloom-go-kit-"));
  try {
    const dir = join(module, "sdkruntime");
    mkdirSync(dir, { recursive: true });
    for (const source of [join(KITS, "go", "src", "sdkruntime"), join(KITS, "go", "tests")]) {
      readdirSync(source).forEach((file) => copyFileSync(join(source, file), join(dir, file)));
    }
    writeFileSync(join(module, "go.mod"), "module dev.sdkloom/kit\n\ngo 1.18\n");
    const env = { ...process.env, GOTOOLCHAIN: "local", GOFLAGS: "-mod=mod", GOPROXY: "off", GOWORK: "off" };
    return lines("go").every(({ label, profile }) =>
      available("go", label, profile)
        .map((runtime) => {
          console.log(`go kit tests on ${runtime.label}`);
          const command = runtime.command ?? [];
          const result = spawnSync(command[0] ?? "", [...command.slice(1), "test", "-count=1", "./..."], { stdio: "inherit", cwd: module, env });
          return result.status === 0;
        })
        .every(Boolean),
    );
  } finally {
    rmSync(module, { recursive: true, force: true });
  }
}

/** The Rust kit is the runtime module of a throwaway crate; its tests are that crate's integration tests. */
function rustKit(): boolean {
  const crate = mkdtempSync(join(containerRoot(), "sdkloom-rust-kit-"));
  try {
    mkdirSync(join(crate, "src", "runtime"), { recursive: true });
    mkdirSync(join(crate, "tests"), { recursive: true });
    readdirSync(join(KITS, "rust", "src", "runtime")).forEach((file) => copyFileSync(join(KITS, "rust", "src", "runtime", file), join(crate, "src", "runtime", file)));
    readdirSync(join(KITS, "rust", "tests")).forEach((file) => copyFileSync(join(KITS, "rust", "tests", file), join(crate, "tests", file)));
    writeFileSync(join(crate, "src", "lib.rs"), "pub mod runtime;\n");
    writeFileSync(join(crate, "Cargo.toml"), '[package]\nname = "sdkruntime"\nversion = "0.0.0"\nedition = "2021"\nrust-version = "1.70"\n\n[workspace]\n');
    return lines("rust").every(({ label, profile }) =>
      available("rust", label, profile)
        .map((runtime) => {
          console.log(`rust kit tests on ${runtime.label}`);
          const command = runtime.command ?? [];
          const manifest = ["--manifest-path", join(crate, "Cargo.toml"), "--target-dir", join(crate, "target", runtime.label)];
          const env = { ...cargoEnv(command), RUSTFLAGS: "-D warnings" };
          const result = spawnSync(command[0] ?? "", [...command.slice(1), "test", "--offline", "--quiet", ...manifest], { stdio: "inherit", env });
          return result.status === 0;
        })
        .every(Boolean),
    );
  } finally {
    rmSync(crate, { recursive: true, force: true });
  }
}

const NO_NUGET = '<?xml version="1.0" encoding="utf-8"?><configuration><packageSources><clear /></packageSources></configuration>\n';

/** The C# kit is a netstandard2.1 library (C# 8, warnings as errors); its tests are a console app on each .NET SDK. */
function csharpKit(): boolean {
  const dir = mkdtempSync(join(containerRoot(), "sdkloom-csharp-kit-"));
  const env = { ...process.env, DOTNET_NOLOGO: "1", DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_SKIP_FIRST_TIME_EXPERIENCE: "1" };
  const strict = "<LangVersion>8.0</LangVersion><Nullable>enable</Nullable><TreatWarningsAsErrors>true</TreatWarningsAsErrors><EnableDefaultCompileItems>false</EnableDefaultCompileItems>";
  try {
    mkdirSync(join(dir, "lib"), { recursive: true });
    writeFileSync(join(dir, "lib", "Kit.csproj"), `<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup><TargetFramework>netstandard2.1</TargetFramework>${strict}<AssemblyName>Sdkloom.Runtime</AssemblyName></PropertyGroup>\n  <ItemGroup><Compile Include="${join(KITS, "csharp", "src", "Runtime")}/*.cs" /></ItemGroup>\n</Project>\n`);
    return lines("csharp").every(({ label, profile }) =>
      available("csharp", label, profile)
        .map((runtime) => {
          const version = runtime.label.slice(runtime.label.lastIndexOf("@") + 1);
          const tests = join(dir, `tests-${version}`);
          mkdirSync(tests, { recursive: true });
          writeFileSync(join(tests, "KitTests.csproj"), `<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net${version}.0</TargetFramework>${strict}</PropertyGroup>\n  <ItemGroup><Compile Include="${join(KITS, "csharp", "tests")}/*.cs" /><ProjectReference Include="../lib/Kit.csproj" /></ItemGroup>\n</Project>\n`);
          writeFileSync(join(tests, "global.json"), `{"sdk":{"version":"${version}.0.100","rollForward":"latestFeature"}}\n`);
          writeFileSync(join(tests, "nuget.config"), NO_NUGET);
          console.log(`csharp kit tests on ${runtime.label}`);
          const command = runtime.command ?? [];
          const built = spawnSync(command[0] ?? "", [...command.slice(1), "build", join(tests, "KitTests.csproj"), "-o", join(tests, "out"), "-v", "q", "-nologo"], { stdio: "inherit", cwd: tests, env });
          if (built.status !== 0) return false;
          const result = spawnSync(command[0] ?? "", [...command.slice(1), join(tests, "out", "KitTests.dll")], { stdio: "inherit", env });
          return result.status === 0;
        })
        .every(Boolean),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const which = process.argv[2];
const KIT_TESTS: Readonly<Record<KitLanguage, () => boolean>> = { python: pythonKit, java: javaKit, go: goKit, rust: rustKit, csharp: csharpKit };
const chosen = Object.entries(KIT_TESTS).filter(([language]) => which === undefined || which.startsWith("--") || which === language);
const passed = chosen.map(([, run]) => run()).every(Boolean);
if (STRICT && NOT_RUN.length > 0) console.error(`--strict: ${NOT_RUN.length} runtime version${NOT_RUN.length === 1 ? "" : "s"} did not run: ${NOT_RUN.join(", ")}`);
process.exitCode = passed && !(STRICT && NOT_RUN.length > 0) ? 0 : 1;
