// Finds the interpreters, JDKs and compilers for the versions a kit tests (kits/<lang>/versions.json): an explicit
// variable first (SDKLOOM_PYTHON_3_8, SDKLOOM_JAVA_HOME_11, …), then the places the language module lists.
// Nothing is downloaded here.

import { spawnSync } from "node:child_process";
import type { Language } from "./kits.ts";
import { languageModule } from "./languages/index.ts";
import type { ToolchainSpec } from "./languages/types.ts";

export interface Toolchain {
  readonly language: Language;
  /** The version asked for, e.g. "3.8". */
  readonly version: string;
  /** What was found, e.g. "3.8.20". */
  readonly found: string;
  /** What was found: an executable or an installation directory (a JDK home). */
  readonly command: string;
}

/** "3.8.20" from `python --version`, "8.0.512" from java's "1.8.0_512", "18.20.8" from `node --version`. */
export function parseVersionOutput(language: Language, output: string): string | undefined {
  return languageModule(language).toolchain.parseVersion(output);
}

export function matchesVersion(found: string, wanted: string): boolean {
  const have = found.split(".");
  return wanted.split(".").every((part, index) => have[index] === part);
}

/** SDKLOOM_PYTHON_3_8 for ("SDKLOOM_PYTHON", "3.8"). */
export function toolchainVariable(spec: ToolchainSpec, version: string): string {
  return `${spec.variable}_${version.replaceAll(".", "_")}`;
}

function probe(spec: ToolchainSpec, candidate: string): string | undefined {
  // A child of `node --test` must not think it is a test reporter, or `node --version` prints nothing.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "NODE_TEST_CONTEXT"));
  const result = spawnSync(spec.executable(candidate), spec.versionArgs, { encoding: "utf8", timeout: 20_000, env });
  if (result.error !== undefined || result.status !== 0) return undefined;
  return spec.parseVersion(`${result.stdout}${result.stderr}`);
}

const cache = new Map<string, Toolchain | undefined>();

/** The first installed toolchain whose version starts with `version`, or undefined. */
export function resolveToolchain(language: Language, version: string): Toolchain | undefined {
  const spec = languageModule(language).toolchain;
  const explicit = process.env[toolchainVariable(spec, version)];
  const key = `${language}@${version}@${explicit ?? ""}`;
  if (cache.has(key)) return cache.get(key);
  let result: Toolchain | undefined;
  for (const candidate of [...(explicit === undefined ? [] : [explicit]), ...spec.candidates(version)]) {
    if (candidate === "") continue;
    const found = probe(spec, candidate);
    // An explicit SDKLOOM_* variable is the user's choice and wins as long as the tool runs.
    if (found !== undefined && (candidate === explicit || matchesVersion(found, version))) {
      result = { language, version, found, command: candidate };
      break;
    }
  }
  cache.set(key, result);
  return result;
}
