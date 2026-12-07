// Validates conformance/index.json and conformance/not-applicable.json.

import { collect, isNonEmptyString, isRecord } from "./checks.ts";

const SUITE_VERSION = /^\d+\.\d+\.\d+$/;

/** `caseIds` are the ids of the case files that exist on disk. */
export function validateIndex(value: unknown, caseIds: ReadonlySet<string>): string[] {
  if (!isRecord(value)) return ["$: must be an object"];
  return collect((report) => {
    if (typeof value["suite"] !== "string" || !SUITE_VERSION.test(value["suite"])) report("suite", "must be a version like 1.2.3");

    const listed = new Set<string>();
    const cases: unknown = value["cases"];
    if (!Array.isArray(cases)) {
      report("cases", "must be a list");
      return;
    }
    cases.forEach((id: unknown, index) => {
      const path = `cases[${index}]`;
      if (typeof id !== "string") {
        report(path, "must be a string");
        return;
      }
      if (listed.has(id)) report(path, `duplicate case ${id}`);
      else if (!caseIds.has(id)) report(path, `no case file for ${id}`);
      listed.add(id);
    });
    [...caseIds].filter((id) => !listed.has(id)).forEach((id) => report("cases", `case ${id} is not listed`));
  });
}

/** Shape: { "<language>": { "<case id>": "<reason>" } }. With `languages`, a language the suite does not cover is reported, so a typo cannot silently mark nothing. */
export function validateNotApplicable(value: unknown, caseIds: ReadonlySet<string>, languages?: ReadonlySet<string>): string[] {
  if (!isRecord(value)) return ["$: must be an object"];
  return collect((report) => {
    for (const [language, entries] of Object.entries(value)) {
      if (languages !== undefined && !languages.has(language)) report(language, `unknown language (expected one of ${[...languages].join(", ")})`);
      if (!isRecord(entries)) {
        report(language, "must be an object");
        continue;
      }
      for (const [id, reason] of Object.entries(entries)) {
        if (!caseIds.has(id)) report(`${language}.${id}`, "unknown case");
        else if (!isNonEmptyString(reason)) report(`${language}.${id}`, "needs a reason");
      }
    }
  });
}
