// The conformance report: what ran, what passed, and, explicitly, what did not run or does not apply.
// Pure: the CLI feeds it results; nothing here starts a toolchain.

import { renderMatrix, type Outcome } from "./matrix.ts";

/** One matrix column: a target on one runtime version, or the reason it was not run. */
export interface ColumnInput {
  /** E.g. "python@3.8". */
  readonly label: string;
  readonly language: string;
  /** Why the column was not run (a runtime that is not installed, say). Absent: it ran. */
  readonly skipped?: string;
}

export interface ReportInput {
  readonly cases: readonly { readonly id: string; readonly name: string }[];
  /** Every language the suite is meant to cover, whether or not it has a column. */
  readonly languages: readonly string[];
  readonly columns: readonly ColumnInput[];
  /** Key: "<column label>:<case id>". */
  readonly results: ReadonlyMap<string, Outcome>;
  /** conformance/not-applicable.json: { "<language>": { "<case id>": "<reason>" } }. */
  readonly notApplicable: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /** Strict: a language that was skipped or only partly run fails the report. */
  readonly strict: boolean;
}

/**
 * passed: every column ran and every case passed or is declared n/a.
 * failed: a case failed or has no result.
 * skipped: no column of the language ran.
 * partial: some columns ran, others were not run.
 * unsupported: every case is declared not applicable to the language.
 */
export type LanguageStatus = "passed" | "failed" | "skipped" | "partial" | "unsupported";

export interface LanguageReport {
  readonly language: string;
  readonly status: LanguageStatus;
  /** Columns that ran. */
  readonly ran: readonly string[];
  readonly skipped: readonly { readonly label: string; readonly reason: string }[];
  readonly notApplicable: readonly { readonly id: string; readonly reason: string }[];
}

export interface Report {
  readonly input: ReportInput;
  readonly languages: readonly LanguageReport[];
  /** Why the report is not ok; empty when it is. */
  readonly problems: readonly string[];
  readonly ok: boolean;
}

function reasonsOf(input: ReportInput, language: string): { id: string; reason: string }[] {
  const declared = input.notApplicable[language] ?? {};
  return input.cases.flatMap((entry) => {
    const reason = declared[entry.id];
    return reason === undefined ? [] : [{ id: entry.id, reason }];
  });
}

/** The outcome shown for one case on one column that ran: declared n/a wins, a missing result is a failure. */
function cellOf(input: ReportInput, language: string, label: string, id: string): Outcome | "missing" {
  if (input.notApplicable[language]?.[id] !== undefined) return "n/a";
  return input.results.get(`${label}:${id}`) ?? "missing";
}

function languageReport(input: ReportInput, language: string, problems: string[]): LanguageReport {
  const columns = input.columns.filter((column) => column.language === language);
  const skipped = columns.flatMap((column) => (column.skipped === undefined ? [] : [{ label: column.label, reason: column.skipped }]));
  const ran = columns.filter((column) => column.skipped === undefined).map((column) => column.label);
  const notApplicable = reasonsOf(input, language);

  let failed = false;
  for (const label of ran) {
    for (const entry of input.cases) {
      const cell = cellOf(input, language, label, entry.id);
      if (cell === "fail") problems.push(`${label} ${entry.id}: failed`);
      if (cell === "missing") problems.push(`${label} ${entry.id}: no result (the harness reported nothing)`);
      failed ||= cell === "fail" || cell === "missing";
    }
  }

  const everyCaseDeclared = input.cases.length > 0 && notApplicable.length === input.cases.length;
  const status: LanguageStatus = everyCaseDeclared ? "unsupported" : ran.length === 0 ? "skipped" : failed ? "failed" : skipped.length > 0 ? "partial" : "passed";
  return { language, status, ran, skipped, notApplicable };
}

export function buildReport(input: ReportInput): Report {
  const problems: string[] = [];
  if (input.cases.length === 0) problems.push("the suite has no cases");
  const languages = input.languages.map((language) => languageReport(input, language, problems));
  const executed = languages.some((entry) => entry.status !== "unsupported" && entry.ran.length > 0);
  if (input.cases.length > 0 && !executed) problems.push("no target ran any case");
  if (input.strict) {
    languages
      .filter((entry) => entry.status === "skipped" || entry.status === "partial")
      .forEach((entry) => problems.push(`strict: ${entry.language} was ${entry.status}; every runtime version of every target must run`));
  }
  return { input, languages, problems, ok: problems.length === 0 };
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function describe(entry: LanguageReport, caseCount: number): string {
  switch (entry.status) {
    case "passed":
      return entry.notApplicable.length === 0 ? "passed" : `passed (${plural(entry.notApplicable.length, "case")} declared n/a)`;
    case "failed":
      return "FAILED — see the failures above";
    case "skipped":
      return `SKIPPED — ${entry.skipped.length === 0 ? "no runtime column for this target" : entry.skipped.map((skip) => `${skip.label} not run: ${skip.reason}`).join("; ")}`;
    case "partial":
      return `PARTIAL — ran ${entry.ran.join(", ")}; ${entry.skipped.map((skip) => `${skip.label} not run: ${skip.reason}`).join("; ")}`;
    case "unsupported":
      return `UNSUPPORTED — all ${plural(caseCount, "case")} declared n/a`;
  }
}

/** The matrix, then one explicit line per language and per n/a case, a summary and the verdict. */
export function renderReport(report: Report): string {
  const { input } = report;
  const results = new Map<string, Outcome>();
  for (const column of input.columns.filter((entry) => entry.skipped === undefined)) {
    for (const entry of input.cases) {
      const cell = cellOf(input, column.language, column.label, entry.id);
      if (cell !== "missing") results.set(`${column.label}:${entry.id}`, cell);
    }
  }
  const count = (status: LanguageStatus): number => report.languages.filter((entry) => entry.status === status).length;
  const lines = [
    renderMatrix({ cases: input.cases, languages: input.columns.map((column) => column.label), results }).trimEnd(),
    // A failed case is already in the matrix (✗) and in the lines the run printed; only the other problems are repeated.
    ...report.problems.filter((problem) => !problem.startsWith("strict:") && !problem.endsWith(": failed")).map((problem) => `problem: ${problem}`),
    ...report.languages.map((entry) => `${entry.language}: ${describe(entry, input.cases.length)}`),
    ...report.languages.flatMap((entry) => entry.notApplicable.map((skip) => `${entry.language} ${skip.id} n/a: ${skip.reason}`)),
    ...report.problems.filter((problem) => problem.startsWith("strict:")).map((problem) => `problem: ${problem}`),
    [
      plural(report.languages.length, "language"),
      `${count("passed")} passed`,
      `${count("failed")} failed`,
      `${count("skipped")} skipped`,
      `${count("partial")} partial`,
      `${count("unsupported")} unsupported`,
    ].join(" · "),
    report.ok ? "conformance: ok" : "conformance: FAILED",
  ];
  return `${lines.join("\n")}\n`;
}
