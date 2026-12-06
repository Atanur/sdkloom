// TypeScript: the SDK as source for TypeScript users and as stripped JavaScript on npm, tested on every Node.js version.

import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { extname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { generateTypeScript, type Kit } from "@sdkloom/gen-typescript";
import { npmPackage, purl } from "@sdkloom/packager";
import { listFiles } from "../io.ts";
import { loadKit, lockOf, profilesOf, SDKLOOM_VERSION, type TargetBuild } from "../kits.ts";
import { printOutput } from "../packaging.ts";
import { npmUpload } from "../registries.ts";
import { observeJavaScript, roundTripJavaScript, writeJavaScript } from "../scenarios-javascript.ts";
import type { ColumnContext, LanguageModule } from "./types.ts";

/** Loaded into the test process so tests outside this repository can import @sdkloom/core. */
// .ts in the repository, .js in the published package.
const RESOLVE_CORE = pathToFileURL(join(import.meta.dirname, "..", `resolve-core${extname(import.meta.filename)}`)).href;

export function loadTypeScriptKit(): Kit {
  return loadKit("typescript", "src", ".ts", profilesOf("typescript").base);
}

function installed(dir: string, suffix: readonly string[]): string[] {
  try {
    return readdirSync(dir).map((name) => join(dir, name, ...suffix));
  } catch {
    return [];
  }
}

/** The JavaScript form of the SDK, written once per run. */
function javaScript(column: ColumnContext): string {
  return column.ws.once(`js:${column.target.name}`, () => writeJavaScript(column.target, column.ws.path(`${column.target.name}-js`)));
}

function authorTests(root: string, dir: string, out: (line: string) => void): boolean {
  const files = listFiles(join(root, dir))
    .filter((path) => path.endsWith(".test.ts"))
    .map((path) => join(dir, path));
  if (files.length === 0) {
    out(`no TypeScript tests in ${dir}/`);
    return true;
  }
  // A test runner started from inside another test run must not report to the outer one.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "NODE_TEST_CONTEXT"));
  const result = spawnSync(process.execPath, ["--import", RESOLVE_CORE, "--test", "--test-reporter=tap", ...files], { cwd: root, encoding: "utf8", env });
  printOutput(`${result.stdout}${result.stderr}`, out);
  return result.status === 0;
}

export const typescript: LanguageModule = {
  language: "typescript",
  toolchain: {
    variable: "SDKLOOM_NODE",
    versionArgs: ["--version"],
    parseVersion: (output) => /v(\d+\.\d+\.\d+)/.exec(output)?.[1],
    candidates: () => {
      const home = homedir();
      return [
        process.execPath,
        ...installed(join(home, ".local", "share", "fnm", "node-versions"), ["installation", "bin", "node"]),
        ...installed(join(home, "Library", "Application Support", "fnm", "node-versions"), ["installation", "bin", "node"]),
        ...installed(join(home, ".nvm", "versions", "node"), ["bin", "node"]),
        "node",
      ];
    },
    executable: (candidate) => candidate,
    fallback: process.execPath,
    image: (version) => `node:${version}-slim`,
    tool: "node",
  },

  build: ({ project, ir, middlewareSources, logicSources }) => {
    const target = project.config.targets.typescript;
    if (target === undefined) return [];
    const kit = loadTypeScriptKit();
    const output = generateTypeScript({
      ir,
      middlewareSources,
      logicSources,
      kit,
      packageName: target.package,
      version: project.config.version,
      sdkloomVersion: SDKLOOM_VERSION,
      source: project.config.source,
    });
    const built: TargetBuild = {
      language: "typescript",
      name: "typescript",
      profile: profilesOf("typescript").base,
      packageName: target.package,
      outDir: target.outDir ?? "generated/typescript",
      files: output.files,
      lockFile: lockOf("typescript", ir, kit, output),
    };
    return [built];
  },

  observe: (column, scenarios) => observeJavaScript(column.runtime.command, javaScript(column), column.ir, scenarios),
  roundTrip: (column, samples) => roundTripJavaScript(column.runtime.command, javaScript(column), samples),
  // TypeScript tests run on the current Node.js, which strips types; other versions run the scenarios.
  authorTests: (suite) => authorTests(suite.root, suite.dir, suite.io.out),
  testFile: /\.test\.ts$/,

  pack: (project, target, metadata) => {
    const artifact = npmPackage(new Map(target.files), metadata);
    const manifest = artifact.manifest as { name: string; version: string };
    return { target, artifact, upload: npmUpload(artifact, manifest), name: manifest.name, purl: purl("typescript", manifest.name, project.config.version) };
  },
};
