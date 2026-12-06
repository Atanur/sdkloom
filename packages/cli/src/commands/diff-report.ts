// Machine-readable forms of `sdkloom diff`: a JSON document for scripts, and a SARIF 2.1.0 log for code scanners.
// Both print the same changes as the text report, with the same order and wording.

import { bumpOf, nextVersion, type Bump, type Change, type Language } from "@sdkloom/differ";
import { SDKLOOM_VERSION } from "../kits.ts";
import type { Comparison } from "./diff.ts";

export type Format = "json" | "sarif";

/** What `sdkloom diff` found, in the order the keys are printed. */
export interface DiffReport {
  /** The git ref or api.json file the SDK was compared with. */
  readonly baseline: string;
  /** The SDK's current version. */
  readonly version: string;
  /** The release the changes need: the largest over the SDK's languages. */
  readonly bump: Bump;
  readonly nextVersion: string;
  readonly bumpByLanguage: Readonly<Record<Language, Bump>>;
  /** With --behavior: whether the SDK still passes the baseline's scenarios and tests. */
  readonly behavior?: "passed" | "failed";
  readonly changes: readonly Change[];
}

export function diffReport(comparison: Comparison, behavior?: boolean): DiffReport {
  const { changes, languages, project } = comparison;
  const bump = bumpOf(changes, languages);
  const bumpByLanguage = Object.fromEntries(languages.map((language) => [language, bumpOf(changes, language)])) as Record<Language, Bump>;
  return {
    baseline: comparison.ref,
    version: project.config.version,
    bump,
    nextVersion: nextVersion(project.config.version, bump),
    bumpByLanguage,
    ...(behavior === undefined ? {} : { behavior: behavior ? "passed" : "failed" }),
    changes,
  };
}

/** "FIELD-REMOVED" → "Field removed": the rule id, for scanners that show a title per rule. */
function title(rule: string): string {
  const words = rule.toLowerCase().replaceAll("-", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The bump column of the text report: "major" when every language agrees, else "typescript major, python minor". */
export function bumpsOf(change: Change, languages: readonly Language[]): string {
  const values = [...new Set(languages.map((language) => change.bump[language]))];
  if (values.length === 1) return values[0] ?? "patch";
  return languages.map((language) => `${language} ${change.bump[language]}`).join(", ");
}

function text(change: Change, languages: readonly Language[]): string {
  return `${change.path}: ${change.message} [${bumpsOf(change, languages)}]`;
}

/** The strongest change over the SDK's languages, as a SARIF level: breaking changes are errors. */
function level(change: Change, languages: readonly Language[]): "error" | "warning" | "note" {
  const bump = bumpOf([change], languages);
  return bump === "major" ? "error" : bump === "minor" ? "warning" : "note";
}

/** SARIF 2.1.0 (https://docs.oasis-open.org/sarif/sarif/v2.1.0/sarif-v2.1.0.html), one result per change. */
export function sarifLog(changes: readonly Change[], languages: readonly Language[]): string {
  const rules = [...new Set(changes.map((change) => change.rule))].map((id) => ({ id, shortDescription: { text: title(id) } }));
  const results = changes.map((change) => ({
    ruleId: change.rule,
    level: level(change, languages),
    message: { text: text(change, languages) },
    locations: [{ logicalLocations: [{ fullyQualifiedName: change.path, name: change.path.split(".").pop() ?? change.path }] }],
  }));
  const log = {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [{ tool: { driver: { name: "sdkloom", informationUri: "https://github.com/Atanur/sdkloom", version: SDKLOOM_VERSION, rules } }, results }],
  };
  return `${JSON.stringify(log, null, 2)}\n`;
}
