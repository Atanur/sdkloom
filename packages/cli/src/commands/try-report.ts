// The report of `sdkloom try`: its shape (the documented --json output) and its human-readable rendering.

import { plural } from "../io.ts";

/** Bumped when the JSON shape changes incompatibly. */
export const TRY_SCHEMA_VERSION = 1;

export type StepStatus = "pass" | "fail" | "not-run" | "skipped";

export interface Diagnostic {
  readonly severity: "error" | "warning" | "info";
  readonly message: string;
}

export interface ImportReport {
  readonly ok: boolean;
  /** What the definition holds; null when the document could not be imported. */
  readonly counts: { readonly operations: number; readonly models: number; readonly otherTypes: number } | null;
  readonly diagnostics: readonly Diagnostic[];
}

export interface StepReport {
  readonly status: StepStatus;
  readonly diagnostics: readonly Diagnostic[];
}

export interface TargetReport {
  readonly language: string;
  readonly ok: boolean;
  readonly build: StepReport;
  readonly test: StepReport;
}

/** The JSON `sdkloom try --json` prints. Keys and array order are fixed; nothing in it depends on time or on the machine. */
export interface TryReport {
  readonly schemaVersion: typeof TRY_SCHEMA_VERSION;
  readonly command: "try";
  /** The OpenAPI file as it was given on the command line. */
  readonly input: string;
  readonly ok: boolean;
  readonly import: ImportReport;
  readonly targets: readonly TargetReport[];
}

const LABEL: Readonly<Record<StepStatus, string>> = { pass: "pass", fail: "FAIL", "not-run": "not run", skipped: "skipped" };

function diagnosticLines(diagnostics: readonly Diagnostic[], indent: string): string[] {
  return diagnostics.flatMap((entry) => entry.message.split("\n").map((line, index) => (index === 0 ? `${indent}${entry.severity}: ${line}` : `${indent}  ${line}`)));
}

function importLines(report: ImportReport): string[] {
  const { counts } = report;
  const headline =
    counts === null ? "Import: FAIL" : `Import: ${plural(counts.operations, "operation")}, ${plural(counts.models, "model")}, ${plural(counts.otherTypes, "other type")}`;
  return [headline, ...diagnosticLines(report.diagnostics, "  ")];
}

function targetLines(target: TargetReport): string[] {
  return [
    `${target.language}: build ${LABEL[target.build.status]}, test ${LABEL[target.test.status]}`,
    ...diagnosticLines(target.build.diagnostics, "  "),
    ...diagnosticLines(target.test.diagnostics, "  "),
  ];
}

/** The report as the lines `sdkloom try` prints without --json. */
export function renderReport(report: TryReport): string[] {
  const failed = report.targets.filter((target) => !target.ok).length;
  const verdict = report.ok
    ? "Result: ok; nothing in your project was changed"
    : `Result: failed (${report.import.ok ? plural(failed, "target") : "import"}); nothing in your project was changed`;
  return [`sdkloom try ${report.input}`, ...importLines(report.import), ...report.targets.flatMap(targetLines), verdict];
}
