// Supported language versions are part of the contract: raising the minimum (Python >=3.8 → >=3.9) breaks users on the
// old version, so it needs a major release in that language; lowering it only adds users.

import type { Bump, Change, Language } from "./diff.ts";
import { LANGUAGES } from "./diff.ts";

function minimum(range: string): number[] | undefined {
  const match = />=\s*(\d+(?:\.\d+)*)/.exec(range);
  return match?.[1]?.split(".").map(Number);
}

function compare(a: readonly number[], b: readonly number[]): number {
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** Changes in supported ranges, given as language → range (e.g. { python: ">=3.8" }). */
export function diffSupport(before: Readonly<Partial<Record<Language, string>>>, after: Readonly<Partial<Record<Language, string>>>): Change[] {
  return LANGUAGES.flatMap((language): Change[] => {
    const old = before[language];
    const now = after[language];
    if (old === undefined || now === undefined || old === now) return [];
    const oldMin = minimum(old);
    const newMin = minimum(now);
    if (oldMin === undefined || newMin === undefined) return [];
    const order = compare(newMin, oldMin);
    if (order === 0) return [];
    const bump = Object.fromEntries(LANGUAGES.map((candidate) => [candidate, candidate === language ? (order > 0 ? "major" : "minor") : "patch"])) as Record<Language, Bump>;
    return [{ rule: order > 0 ? "SUPPORT-NARROWED" : "SUPPORT-WIDENED", path: `support.${language}`, message: `${language} ${now} instead of ${old}`, bump }];
  });
}
