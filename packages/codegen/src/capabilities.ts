// Capability tables and strategy selection (docs/06-language-versions.md §1–2).
// Generators never compare language versions directly; they ask for capabilities.

import { compareVersions, parseVersion } from "@sdkloom/kit";

/** Capability name → first language version that has it, e.g. { records: "16" }. */
export type CapabilityTable = Readonly<Record<string, string>>;

/** One way to implement a concern, usable when every required capability is present. */
export interface StrategyRule {
  readonly concern: string;
  readonly strategy: string;
  readonly requires: readonly string[];
}

export function capabilitiesFor(table: CapabilityTable, version: string): ReadonlySet<string> {
  const target = parseVersion(version);
  const available = Object.entries(table)
    .filter(([, since]) => compareVersions(target, parseVersion(since)) >= 0)
    .map(([name]) => name)
    .sort();
  return new Set(available);
}

/**
 * Picks, for every concern, the first rule whose required capabilities are all available.
 * Pass `known` (the capability table's names) to catch misspelled capability names.
 */
export function selectStrategies(
  rules: readonly StrategyRule[],
  available: ReadonlySet<string>,
  known?: readonly string[],
): Record<string, string> {
  if (known !== undefined) {
    const knownNames = new Set(known);
    for (const rule of rules) {
      const unknown = rule.requires.find((name) => !knownNames.has(name));
      if (unknown !== undefined) throw new Error(`unknown capability "${unknown}" in strategy ${rule.strategy}`);
    }
  }

  const concerns = [...new Set(rules.map((rule) => rule.concern))];
  return Object.fromEntries(
    concerns.map((concern) => {
      const rule = rules.find((candidate) => candidate.concern === concern && candidate.requires.every((name) => available.has(name)));
      if (rule === undefined) throw new Error(`no strategy for "${concern}" with capabilities [${[...available].join(", ")}]`);
      return [concern, rule.strategy];
    }),
  );
}
