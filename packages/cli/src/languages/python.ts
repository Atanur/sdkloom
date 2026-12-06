// Python: one runtime kit for 2.7 and 3, the default package for 3.8+ and the py27 variant; tested with each interpreter.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { generatePython, kitFor, pep440, type PythonKit } from "@sdkloom/gen-python";
import { purl, pythonWheel } from "@sdkloom/packager";
import { listFiles } from "../io.ts";
import { defaultModule, loadKit, lockOf, profilesOf, PYTHON_MIDDLEWARE_FILE, PYTHON_RUNTIME, SDKLOOM_VERSION, variantProfile, withVariants, type TargetBuild } from "../kits.ts";
import { printOutput } from "../packaging.ts";
import type { KitProfile } from "../profiles.ts";
import { pypiUpload } from "../registries.ts";
import { ProjectError } from "../project.ts";
import { installed, spawnCommand, type InstalledRuntime } from "../runtimes.ts";
import { observePython, PYTHON, pythonEnv, roundTripPython } from "../scenarios-python.ts";
import { runTranspiledPython } from "../transpiled-tests.ts";
import type { LanguageModule, SuiteContext } from "./types.ts";

/** Native Python tests live in <tests>/python/. */
const PYTHON_TESTS = "python";

export function loadPythonKit(profile: KitProfile = profilesOf("python").base): PythonKit {
  return { ...loadKit("python", PYTHON_RUNTIME, ".py", profile), syntax: profile.strategies["syntax"] === "py27" ? "py27" : "py3" };
}

function nativeTests(suite: SuiteContext, runtimes: readonly InstalledRuntime[]): boolean {
  const { root, dir, target, io } = suite;
  const testDir = join(dir, PYTHON_TESTS);
  if (!existsSync(join(root, testDir)) || !listFiles(join(root, testDir)).some((path) => /(^|\/)test_[^/]*\.py$/.test(path))) {
    io.out(`no Python tests in ${testDir}/`);
    return true;
  }
  return runtimes
    .map((runtime) => {
      io.out(`Python tests on ${runtime.label}`);
      const result = spawnCommand(runtime.command, ["-m", "unittest", "discover", "-s", testDir, "-t", testDir], {
        cwd: root,
        env: pythonEnv({ PYTHONPATH: join(root, target.outDir) }),
      });
      if (result.error !== undefined) {
        io.out(`could not run the Python tests with ${runtime.command.join(" ")}: ${result.error.message}`);
        return false;
      }
      printOutput(`${result.stdout}${result.stderr}`, io.out);
      return result.status === 0;
    })
    .every(Boolean);
}

export const python: LanguageModule = {
  language: "python",
  toolchain: {
    variable: "SDKLOOM_PYTHON",
    versionArgs: ["--version"],
    parseVersion: (output) => /Python (\d+\.\d+(?:\.\d+)?)/.exec(output)?.[1],
    candidates: (version) => {
      const uv = spawnSync("uv", ["python", "find", version], { encoding: "utf8", timeout: 20_000 });
      return [`python${version}`, ...(uv.status === 0 ? [uv.stdout.trim()] : []), "python3"];
    },
    executable: (candidate) => candidate,
    fallback: PYTHON,
    image: (version) => `python:${version}-slim`,
    tool: "python",
  },

  build: ({ project, ir, middlewareSources, logicSources }) => {
    const target = project.config.targets.python;
    if (target === undefined) return [];
    const middlewarePath = join(project.root, PYTHON_MIDDLEWARE_FILE);
    const middleware = existsSync(middlewarePath) ? readFileSync(middlewarePath, "utf8") : undefined;
    for (const [name, settings] of Object.entries(target.variants ?? {})) {
      if ((settings as { readonly async?: boolean }).async === true) throw new ProjectError(`targets.python.variants.${name}.async: a Python variant has no async client (the py27 variant cannot have one: asyncio needs Python 3.8). Set async: true on targets.python to give the default package one.`);
    }
    return withVariants(target.variants, (variant): TargetBuild => {
      const profile = variant === undefined ? profilesOf("python").base : variantProfile("python", variant);
      const asynchronous = variant === undefined && target.async === true;
      const kit = kitFor(loadPythonKit(profile), asynchronous);
      const settings = variant === undefined ? undefined : target.variants?.[variant];
      const packageName = variant === undefined ? target.package : (settings?.package ?? `${target.package}-${variant}`);
      const module = target.module ?? defaultModule(target.package);
      const output = generatePython({
        async: asynchronous,
        ir,
        middlewareSources,
        logicSources,
        kit,
        packageName,
        module,
        version: project.config.version,
        sdkloomVersion: SDKLOOM_VERSION,
        source: project.config.source,
        ...(middleware === undefined ? {} : { middleware }),
      });
      const outDir = target.outDir ?? "generated/python";
      return {
        language: "python",
        name: variant === undefined ? "python" : `python-${variant}`,
        profile,
        packageName,
        outDir: variant === undefined ? outDir : (settings?.outDir ?? `${outDir}-${variant}`),
        files: output.files,
        lockFile: lockOf("python", ir, kit, output),
        ...(asynchronous ? { async: true } : {}),
        module,
      };
    });
  },

  observe: ({ root, target, runtime, ir, mode }, scenarios) => observePython(runtime.command, root, target.outDir, target.module ?? "", ir, scenarios, mode === "async"),
  roundTrip: ({ root, target, runtime }, samples) => roundTripPython(runtime.command, root, target.outDir, target.module ?? "", samples),

  /** A variant runs the transpiled tests too (its generated code differs); native tests are written for the default package. */
  authorTests: (suite) => {
    const native = suite.target.name === "python" ? nativeTests(suite, installed(suite.runtimes)) : true;
    return runTranspiledPython(suite.root, suite.dir, suite.ir, suite.target, suite.ws.path(suite.target.name), suite.runtimes, suite.io) && native;
  },
  testFile: /(^|\/)test_[^/]*\.py$/,

  pack: (project, target, metadata) => {
    const version = project.config.version;
    const supports = pep440(target.lockFile.profile.slice(target.lockFile.profile.indexOf("@") + 1));
    const pythonTag = target.profile.strategies["syntax"] === "py27" ? "py2" : "py3";
    const name = target.packageName;
    const artifact = pythonWheel(new Map(target.files), { name, module: target.module ?? "", version, requiresPython: supports, generator: `sdkloom ${SDKLOOM_VERSION}`, pythonTag }, metadata);
    return { target, artifact, upload: pypiUpload(artifact, name, version, pythonTag), name, purl: purl("python", name, version) };
  },
};
