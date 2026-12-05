// Finds the interpreters and JDKs for the versions a kit tests (kits/<lang>/versions.json): explicit variables first,
// then the usual install locations (PATH, uv, sdkman, /Library/Java, fnm, nvm). Nothing is downloaded here.

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Language } from "./build.ts";

export interface Toolchain {
  readonly language: Language;
  /** The version asked for, e.g. "3.8". */
  readonly version: string;
  /** What was found, e.g. "3.8.20". */
  readonly found: string;
  /** python executable, JDK home or node executable. */
  readonly command: string;
}

/** "3.8.20" from `python --version`, "8.0.512" from java's "1.8.0_512", "18.20.8" from `node --version`. */
export function parseVersionOutput(language: Language, output: string): string | undefined {
  if (language === "python") return /Python (\d+\.\d+(?:\.\d+)?)/.exec(output)?.[1];
  if (language === "typescript") return /v(\d+\.\d+\.\d+)/.exec(output)?.[1];
  const quoted = /version "([^"]+)"/.exec(output)?.[1];
  if (quoted === undefined) return undefined;
  const legacy = /^1\.(\d+)\.(\d+)(?:_(\d+))?/.exec(quoted);
  return legacy === null ? quoted.split(/[-+]/)[0] : `${legacy[1]}.${legacy[2]}.${legacy[3] ?? "0"}`;
}

export function matchesVersion(found: string, wanted: string): boolean {
  const have = found.split(".");
  return wanted.split(".").every((part, index) => have[index] === part);
}

const variable = (prefix: string, version: string): string => `SDKLOOM_${prefix}_${version.replaceAll(".", "_")}`;

function probe(language: Language, command: string): string | undefined {
  const executable = language === "java" ? join(command, "bin", "java") : command;
  // A child of `node --test` must not think it is a test reporter, or `node --version` prints nothing.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "NODE_TEST_CONTEXT"));
  const result = spawnSync(executable, language === "java" ? ["-version"] : ["--version"], { encoding: "utf8", timeout: 20_000, env });
  if (result.error !== undefined || result.status !== 0) return undefined;
  return parseVersionOutput(language, `${result.stdout}${result.stderr}`);
}

function children(dir: string): string[] {
  return existsSync(dir) ? readdirSync(dir).map((name) => join(dir, name)) : [];
}

function candidates(language: Language, version: string): string[] {
  const home = homedir();
  if (language === "python") {
    const uv = spawnSync("uv", ["python", "find", version], { encoding: "utf8", timeout: 20_000 });
    return [
      ...(process.env[variable("PYTHON", version)] === undefined ? [] : [process.env[variable("PYTHON", version)] ?? ""]),
      `python${version}`,
      ...(uv.status === 0 ? [uv.stdout.trim()] : []),
      "python3",
    ];
  }
  if (language === "java") {
    return [
      ...(process.env[variable("JAVA_HOME", version)] === undefined ? [] : [process.env[variable("JAVA_HOME", version)] ?? ""]),
      ...children(join(home, ".sdkman", "candidates", "java")).filter((path) => !path.endsWith("current")),
      ...children("/Library/Java/JavaVirtualMachines").map((path) => join(path, "Contents", "Home")),
      ...children("/usr/lib/jvm"),
      ...(process.env["JAVA_HOME"] === undefined ? [] : [process.env["JAVA_HOME"] ?? ""]),
    ];
  }
  const installed = (dir: string, suffix: readonly string[]): string[] => children(dir).map((path) => join(path, ...suffix));
  return [
    ...(process.env[variable("NODE", version)] === undefined ? [] : [process.env[variable("NODE", version)] ?? ""]),
    process.execPath,
    ...installed(join(home, ".local", "share", "fnm", "node-versions"), ["installation", "bin", "node"]),
    ...installed(join(home, "Library", "Application Support", "fnm", "node-versions"), ["installation", "bin", "node"]),
    ...installed(join(home, ".nvm", "versions", "node"), ["bin", "node"]),
    "node",
  ];
}

const cache = new Map<string, Toolchain | undefined>();

/** The first installed toolchain whose version starts with `version`, or undefined. */
export function resolveToolchain(language: Language, version: string): Toolchain | undefined {
  const key = `${language}@${version}@${process.env[variable(language === "java" ? "JAVA_HOME" : language === "python" ? "PYTHON" : "NODE", version)] ?? ""}`;
  if (cache.has(key)) return cache.get(key);
  let result: Toolchain | undefined;
  const explicit = process.env[variable(language === "java" ? "JAVA_HOME" : language === "python" ? "PYTHON" : "NODE", version)];
  for (const command of candidates(language, version)) {
    if (command === "") continue;
    const found = probe(language, command);
    // An explicit SDKLOOM_* variable is the user's choice and wins as long as the tool runs.
    if (found !== undefined && (command === explicit || matchesVersion(found, version))) {
      result = { language, version, found, command };
      break;
    }
  }
  cache.set(key, result);
  return result;
}

/** The versions a kit tests, from kits/<lang>/versions.json. */
export function testedVersions(kitDir: string): string[] {
  const path = join(kitDir, "versions.json");
  if (!existsSync(path)) return [];
  const policy = JSON.parse(readFileSync(path, "utf8")) as { readonly default?: { readonly test?: readonly string[] } };
  return [...(policy.default?.test ?? [])];
}
