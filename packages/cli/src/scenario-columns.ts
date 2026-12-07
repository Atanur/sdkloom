// Matrix columns (a target on one runtime version) and running scenarios on them, shared by `sdkloom test` and
// `sdkloom conformance run`. Results come back as data; printing is the caller's business.

import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Outcome } from "@sdkloom/conformance";
import type { Ir } from "@sdkloom/ir";
import { messageOf } from "./commands/build.ts";
import { containerRoot } from "./containers.ts";
import type { Io } from "./io.ts";
import type { TargetBuild } from "./kits.ts";
import { languageModule } from "./languages/index.ts";
import type { ColumnContext, Workspace } from "./languages/types.ts";
import { judge, observationDifferences, unobservedLayers, type LoadedScenario, type Observation, type Scenario } from "./scenarios.ts";
import { installed, runtimesFor, type InstalledRuntime, type Runtime, type RuntimeOptions } from "./runtimes.ts";

export function workspace(): Workspace & { readonly dispose: () => void } {
  const dir = mkdtempSync(join(containerRoot(), "sdkloom-test-"));
  const results = new Map<string, unknown>();
  return {
    path: (name) => join(dir, name),
    once: <T>(key: string, make: () => T): T => {
      if (!results.has(key)) results.set(key, make());
      return results.get(key) as T;
    },
    dispose: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/** One matrix column: a target on one runtime version. */
export interface Column {
  readonly target: TargetBuild;
  readonly runtime: InstalledRuntime;
  /** "async": the scenarios go through the target's async client. */
  readonly mode?: "async";
}

export function columnsOf(targets: readonly TargetBuild[], options: RuntimeOptions): { columns: Column[]; runtimes: Runtime[] } {
  const runtimes = targets.flatMap((target) => runtimesFor(target.language, target.name, target.profile, options));
  const columns = targets.flatMap((target) => installed(runtimes.filter((runtime) => runtime.target === target.name)).map((runtime) => ({ target, runtime })));
  return { columns, runtimes };
}

export function context(root: string, column: Column, ir: Ir, ws: Workspace, io: Io): ColumnContext {
  return { root, target: column.target, runtime: column.runtime, ir, ws, io, ...(column.mode === undefined ? {} : { mode: column.mode }) };
}

/** The matrix column of a runtime version, or of its async client: "python@3.8+async". */
export function labelOf(runtime: { readonly label: string }, mode?: "async"): string {
  return mode === undefined ? runtime.label : `${runtime.label}+async`;
}

/** A target with an async client runs the scenarios twice: through the blocking client, then through the async one. */
export function withModes(columns: readonly Column[]): Column[] {
  return columns.flatMap((column) => (column.target.async === true ? [column, { ...column, mode: "async" as const }] : [column]));
}

/** Runs one column, turning a harness that cannot start (an interpreter too old, say) into a problem for that column. */
export function attempt<T>(column: Column, problems: string[], run: () => Map<string, T>): Map<string, T> {
  try {
    return run();
  } catch (error: unknown) {
    problems.push(`${labelOf(column.runtime, column.mode)}: ${messageOf(error)}`);
    return new Map();
  }
}

export interface ScenarioRun {
  /** Key: "<column label>:<scenario id>". */
  readonly results: Map<string, Outcome>;
  /** What went wrong, one line each. */
  readonly problems: string[];
  /** Every column that was run, with its async twin. */
  readonly columns: readonly Column[];
}

/**
 * Runs every scenario on every column. `declined` names the scenarios a column is not asked to run (conformance cases
 * declared not applicable to a language): they get "n/a" and are never executed there.
 */
export function observeScenarios(
  root: string,
  loaded: readonly LoadedScenario[],
  columns: readonly Column[],
  ir: Ir,
  io: Io,
  ws: Workspace,
  declined: (column: Column, id: string) => boolean = () => false,
): ScenarioRun {
  const valid = loaded.flatMap((entry) => (entry.scenario === undefined ? [] : [entry.scenario]));
  const results = new Map<string, Outcome>();
  const problems: string[] = [];
  const everyColumn = withModes(columns);
  const label = (column: Column): string => labelOf(column.runtime, column.mode);
  for (const entry of loaded.filter((item) => item.issues.length > 0)) {
    entry.issues.forEach((issue) => problems.push(`${entry.id}: ${issue}`));
    everyColumn.forEach((column) => results.set(`${label(column)}:${entry.id}`, "fail"));
  }
  const blocking = new Map<string, ReadonlyMap<string, Observation>>();
  for (const column of everyColumn) {
    const asked: Scenario[] = valid.filter((scenario) => !declined(column, scenario.id));
    valid.filter((scenario) => declined(column, scenario.id)).forEach((scenario) => results.set(`${label(column)}:${scenario.id}`, "n/a"));
    const observations = asked.length === 0 ? new Map<string, Observation>() : attempt(column, problems, () => languageModule(column.target.language).observe(context(root, column, ir, ws, io), asked));
    if (column.mode === undefined) blocking.set(label(column), observations);
    for (const scenario of asked) {
      const observation = observations.get(scenario.id);
      const before = column.mode === undefined ? undefined : blocking.get(labelOf(column.runtime))?.get(scenario.id);
      // An async run must also match the blocking run of the same scenario, not only the scenario's expectations.
      const found = observation === undefined ? ["the harness reported nothing"] : [...judge(scenario, observation), ...(before === undefined ? [] : observationDifferences(before, observation))];
      found.forEach((problem) => problems.push(`${label(column)} ${scenario.id}: ${problem}`));
      const unobserved = observation === undefined ? [] : unobservedLayers(scenario, observation);
      if (found.length === 0 && unobserved.length > 0) io.out(`${label(column)} ${scenario.id}: ${unobserved.join(", ")} not checked: this language's harness does not report it`);
      results.set(`${label(column)}:${scenario.id}`, found.length > 0 ? "fail" : unobserved.length > 0 ? "n/a" : "pass");
    }
  }
  return { results, problems, columns: everyColumn };
}
