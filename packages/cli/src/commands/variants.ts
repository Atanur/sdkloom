// sdkloom variants <language> — the kit lines a language offers: the default package and the variants below its range.

import { profilesOf, type Language } from "../build.ts";
import { LANGUAGE_MODULES } from "../languages/index.ts";
import type { Io } from "../io.ts";
import type { KitProfile } from "../profiles.ts";

const LANGUAGES: readonly Language[] = LANGUAGE_MODULES.map((module) => module.language);

function strategies(profile: KitProfile): string {
  const entries = Object.entries(profile.strategies);
  return entries.length === 0 ? "" : `  ${entries.map(([name, value]) => `${name}=${value}`).join(", ")}`;
}

function describe(label: string, profile: KitProfile): string {
  const tested = profile.test.length === 0 ? "" : `, tested on ${profile.test.join(", ")}`;
  return `  ${label.padEnd(10)}${profile.range}${tested}${strategies(profile)}`;
}

export function variantsCommand(language: string | undefined, io: Io): number {
  if (language === undefined || !LANGUAGES.includes(language as Language)) {
    io.err(`name a language: ${LANGUAGES.join(", ")}`);
    return 1;
  }
  const { base, variants } = profilesOf(language as Language);
  io.out(`${language}:`);
  io.out(describe("default", base));
  [...variants].forEach(([name, profile]) => io.out(describe(name, profile)));
  if (variants.size === 0) io.out("  no variants");
  else io.out(`Add one to sdkloom.config.ts: targets.${language}.variants: { ${[...variants.keys()][0] ?? ""}: {} }`);
  return 0;
}
