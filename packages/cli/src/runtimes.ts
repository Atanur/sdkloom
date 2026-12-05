// The runtimes a target is tested on: one per version its kit lists in versions.json ("python@3.8", "python@3.15"),
// each with the interpreter, JDK or Node.js found on this machine, or none.

import type { Language } from "./build.ts";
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
  /** python executable, java launcher or node executable; undefined when not installed. */
  readonly command: string | undefined;
  /** How to make the runtime available, shown when it is missing. */
  readonly hint: string;
}

const VARIABLES: Readonly<Record<Language, string>> = { python: "SDKLOOM_PYTHON", java: "SDKLOOM_JAVA_HOME", typescript: "SDKLOOM_NODE" };

function fallback(language: Language): string {
  if (language === "python") return PYTHON;
  if (language === "java") return JAVA;
  return process.execPath;
}

/** One runtime per version the target's kit line tests; target is "java" or "java-jdk8". */
export function runtimesFor(language: Language, target: string, profile: KitProfile): Runtime[] {
  if (profile.test.length === 0) return [{ language, target, label: target, command: fallback(language), hint: "" }];
  return profile.test.map((version) => {
    const found = resolveToolchain(language, version);
    const command = found === undefined ? undefined : language === "java" ? javaIn(found.command) : found.command;
    return { language, target, label: `${target}@${version}`, command, hint: `install it or set ${VARIABLES[language]}_${version.replaceAll(".", "_")}` };
  });
}

export type InstalledRuntime = Runtime & { readonly command: string };

/** The runtimes that are installed; the others show as not run. */
export function installed(runtimes: readonly Runtime[]): InstalledRuntime[] {
  return runtimes.flatMap((runtime) => (runtime.command === undefined ? [] : [{ ...runtime, command: runtime.command }]));
}
