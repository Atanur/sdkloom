// sdkloom conformance run — builds the conformance SDK (conformance/), runs every shared case against every language
// target and prints the report: passed, failed, skipped (a runtime is missing) or unsupported (declared n/a).

import { join } from "node:path";
import { buildReport, renderReport, type ColumnInput } from "@sdkloom/conformance";
import { buildInMemory, writeBuild } from "../build.ts";
import { readJson, type Io } from "../io.ts";
import { LANGUAGE_MODULES } from "../languages/index.ts";
import { loadProject } from "../project.ts";
import { columnsOf, labelOf, observeScenarios, workspace } from "../scenario-columns.ts";
import { loadScenarios } from "../scenarios.ts";
import { messageOf } from "./build.ts";
import { conformanceCheck } from "./conformance-check.ts";

const DIR = "conformance";
const NOT_APPLICABLE = `${DIR}/not-applicable.json`;
const DEFAULT_CASES_DIR = "cases";

export interface ConformanceRunOptions {
  /** Fail when any runtime version is not run (not installed) instead of only reporting it. */
  readonly strict: boolean;
  /** Run versions that are not installed in their official container image. */
  readonly container: boolean;
}

type NotApplicable = Readonly<Record<string, Readonly<Record<string, string>>>>;

function notApplicableOf(root: string): NotApplicable {
  const result = readJson(join(root, NOT_APPLICABLE), NOT_APPLICABLE);
  if (!result.ok) throw new Error(result.message);
  return result.value as NotApplicable;
}

export async function conformanceRun(io: Io, options: ConformanceRunOptions): Promise<number> {
  // A suite that does not validate is not run: its cases could not be trusted to mean anything.
  if (conformanceCheck(io) !== 0) return 1;
  const root = join(io.cwd, DIR);
  const ws = workspace();
  try {
    const project = await loadProject(root);
    const built = buildInMemory(project);
    writeBuild(root, built);

    const { columns, runtimes } = columnsOf(built.targets, options.container ? { container: { projectRoot: root } } : {});
    runtimes.filter((runtime) => runtime.image !== undefined).forEach((runtime) => io.out(`${runtime.label} runs in ${runtime.image ?? ""}`));
    const notApplicable = notApplicableOf(io.cwd);
    const cases = loadScenarios(root, project.config.scenarios ?? DEFAULT_CASES_DIR);
    const run = observeScenarios(root, cases, columns, built.ir, io, ws, (column, id) => notApplicable[column.target.language]?.[id] !== undefined);
    run.problems.forEach((line) => io.out(line));

    const reportColumns: ColumnInput[] = [
      ...runtimes.flatMap((runtime): ColumnInput[] =>
        runtime.command === undefined ? [{ label: runtime.label, language: runtime.language, skipped: `not installed; ${runtime.hint}` }] : [],
      ),
      ...run.columns.map((column): ColumnInput => ({ label: labelOf(column.runtime, column.mode), language: column.target.language })),
    ];
    const order = new Map(runtimes.map((runtime, index) => [runtime.label, index]));
    reportColumns.sort((a, b) => (order.get(a.label.replace(/\+async$/, "")) ?? 0) - (order.get(b.label.replace(/\+async$/, "")) ?? 0));

    const report = buildReport({
      cases: cases.map((entry) => ({ id: entry.id, name: entry.name })),
      languages: LANGUAGE_MODULES.map((module) => module.language),
      columns: reportColumns,
      results: run.results,
      notApplicable,
      strict: options.strict,
    });
    renderReport(report)
      .trimEnd()
      .split("\n")
      .forEach((line) => io.out(line));
    return report.ok ? 0 : 1;
  } catch (error: unknown) {
    io.err(messageOf(error));
    return 1;
  } finally {
    ws.dispose();
  }
}
