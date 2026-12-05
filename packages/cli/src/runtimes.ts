// The runtimes a target is tested on: one per version its kit lists in versions.json ("python@3.8", "python@3.15"),
// each with the interpreter, JDK or Node.js found on this machine, or none.

import { spawnSync } from "node:child_process";
import type { Language } from "./build.ts";
import { containerCommand, containerImage, containersAvailable, ensureImage } from "./containers.ts";
import { JAVA, javaIn } from "./java.ts";
import type { KitProfile } from "./profiles.ts";
import { PYTHON } from "./scenarios-python.ts";
import { resolveToolchain } from "./toolchains.ts";

export interface Runtime {
  readonly language: Language;
  /** The target it runs: "java", or "java-jdk8" for a variant. */
  readonly target: string;
  /** Matrix column, e.g. "python@3.8" or "java-jdk8@8", or just "python" when the kit lists no versions. */
  readonly label: string;
  /** The argv prefix of the python executable, java launcher or node executable; undefined when not installed. */
  readonly command: readonly string[] | undefined;
  /** How to make the runtime available, shown when it is missing. */
  readonly hint: string;
  /** The container image it runs in, when it was not installed here. */
  readonly image?: string;
}

export interface RuntimeOptions {
  /** Run versions that are not installed in their official container image; the project root is mounted. */
  readonly container?: { readonly projectRoot: string; /** False to only name the image (sdkloom doctor). */ readonly pull?: boolean };
}

const VARIABLES: Readonly<Record<Language, string>> = { python: "SDKLOOM_PYTHON", java: "SDKLOOM_JAVA_HOME", typescript: "SDKLOOM_NODE" };

function fallback(language: Language): string {
  if (language === "python") return PYTHON;
  if (language === "java") return JAVA;
  return process.execPath;
}

/** One runtime per version the target's kit line tests; target is "java" or "java-jdk8". */
export function runtimesFor(language: Language, target: string, profile: KitProfile, options: RuntimeOptions = {}): Runtime[] {
  if (profile.test.length === 0) return [{ language, target, label: target, command: [fallback(language)], hint: "" }];
  return profile.test.map((version): Runtime => {
    const label = `${target}@${version}`;
    const found = resolveToolchain(language, version);
    if (found !== undefined) return { language, target, label, command: [language === "java" ? javaIn(found.command) : found.command], hint: "" };
    const hint = `install it, set ${VARIABLES[language]}_${version.replaceAll(".", "_")}, or run with --container`;
    if (options.container === undefined) return { language, target, label, command: undefined, hint };
    if (!containersAvailable()) return { language, target, label, command: undefined, hint: `${hint} (no container engine answered)` };
    const image = containerImage(language, version);
    if (options.container.pull !== false && !ensureImage(image)) return { language, target, label, command: undefined, hint: `${hint} (could not pull ${image})` };
    return { language, target, label, command: containerCommand(language, version, options.container.projectRoot), hint: "", image };
  });
}

export type InstalledRuntime = Runtime & { readonly command: readonly string[] };

/** Runs a runtime's command (its argv prefix) with more arguments. */
export function spawnCommand(
  command: readonly string[],
  args: readonly string[],
  options: { readonly cwd?: string; readonly env?: Readonly<Record<string, string | undefined>>; readonly input?: string; readonly timeout?: number } = {},
): ReturnType<typeof spawnSync> & { readonly stdout: string; readonly stderr: string } {
  return spawnSync(command[0] ?? "", [...command.slice(1), ...args], { encoding: "utf8", ...options });
}

/** The runtimes that are installed; the others show as not run. */
export function installed(runtimes: readonly Runtime[]): InstalledRuntime[] {
  return runtimes.flatMap((runtime) => (runtime.command === undefined ? [] : [{ ...runtime, command: runtime.command }]));
}
