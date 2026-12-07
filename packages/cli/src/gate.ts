// The release gate: a versioned policy that names every target and runtime version a release must be tested on, and an
// evaluator that checks what `sdkloom test` observed against it. A normal run quietly passes when a runtime is missing,
// a scenario never ran or a test could not be transpiled; the gate walks the REQUIRED matrix instead of the observed
// one, so a cell with no result is a violation, never an omission.
//
// Statuses of a cell in the report (the literal strings are part of the machine-readable format):
//   passed         it ran and succeeded
//   failed         it ran and did not succeed
//   not installed  the runtime version is not on this machine (and no container ran it)
//   unsupported    it cannot run by construction: the policy requires a target or runtime the project does not configure,
//                  or the transpiler rejected the syntax of an author test (an SL-xNNN diagnostic)
//   skipped        it could have run but has no result: an author test dropped for another reason, no author tests at
//                  all, or a scenario whose harness reported nothing

import { readFileSync } from "node:fs";
import type { Outcome } from "@sdkloom/conformance";
import { compareText, type SkippedTest } from "./io.ts";

export const GATE_POLICY_FILE = "sdkloom.gate.json";
export const GATE_POLICY_VERSION = 1;
export const GATE_REPORT_VERSION = 1;

export type CellStatus = "passed" | "failed" | "skipped" | "unsupported" | "not installed";
export const CELL_STATUSES: readonly CellStatus[] = ["passed", "failed", "skipped", "unsupported", "not installed"];

export interface GatePolicy {
  readonly version: typeof GATE_POLICY_VERSION;
  /** Target name → the runtime versions it must run on ("python": ["3.8", "3.15"]); [] for a kit that lists no versions. */
  readonly targets: Readonly<Record<string, readonly string[]>>;
  readonly require: {
    /** Every scenario and schema round-trip passes on every required runtime (and on its async client). */
    readonly scenarios: boolean;
    /** Every required target has author tests, and they pass. */
    readonly authorTests: boolean;
    /** No author test is skipped or unsupported (a transpiler diagnostic). */
    readonly zeroSkips: boolean;
  };
}

/** What one `sdkloom test` run observed, in the terms the gate needs. */
export interface GateObservation {
  readonly targets: readonly {
    readonly name: string;
    readonly language: string;
    /** The target has an async client: its scenarios run a second time as "<runtime>+async". */
    readonly async: boolean;
    readonly runtimes: readonly { readonly label: string; readonly installed: boolean }[];
    /** Author test files (native tests of the language, and tests/*.test.ts) that apply to the target. */
    readonly authorTestFiles: number;
    /** What the target's author tests returned; undefined when they did not run. */
    readonly authorTestsPassed: boolean | undefined;
  }[];
  /** Ids of the scenarios found, valid or not. */
  readonly scenarios: readonly string[];
  /** Ids of the schema samples round-tripped. */
  readonly schemaSamples: readonly string[];
  /** Key "<column label>:<scenario id>" → outcome; a missing key means the harness reported nothing. */
  readonly scenarioResults: ReadonlyMap<string, Outcome>;
  /** Key "<runtime label>:<sample id>" → outcome. */
  readonly schemaResults: ReadonlyMap<string, Outcome>;
  readonly skippedTests: readonly SkippedTest[];
}

export type EntryKind = "target" | "runtime" | "scenario" | "schema" | "author-tests" | "author-test";

export interface GateEntry {
  readonly kind: EntryKind;
  readonly target: string;
  readonly runtime?: string;
  readonly id?: string;
  readonly file?: string;
  readonly test?: string;
  readonly status: CellStatus;
  readonly detail?: string;
}

export interface GateReport {
  readonly schemaVersion: typeof GATE_REPORT_VERSION;
  readonly policyVersion: typeof GATE_POLICY_VERSION;
  /** True only when there is no violation. */
  readonly ok: boolean;
  readonly counts: Readonly<Record<CellStatus, number>>;
  readonly entries: readonly GateEntry[];
  readonly violations: readonly string[];
}

// ---- the policy file

const POLICY_KEYS = ["version", "targets", "require"];
const REQUIRE_KEYS = ["scenarios", "authorTests", "zeroSkips"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unknownKeys(value: Record<string, unknown>, known: readonly string[], where: string): string[] {
  return Object.keys(value).filter((key) => !known.includes(key)).map((key) => `${where}: unknown key "${key}"`);
}

/** Validates a parsed policy; an unknown version or key is an error, so a typo cannot loosen the gate. */
export function checkGatePolicy(value: unknown): { readonly policy: GatePolicy } | { readonly issues: readonly string[] } {
  if (!isRecord(value)) return { issues: ["the policy must be a JSON object"] };
  const issues = unknownKeys(value, POLICY_KEYS, "policy");
  if (value["version"] !== GATE_POLICY_VERSION) issues.push(`"version" must be ${GATE_POLICY_VERSION}, not ${JSON.stringify(value["version"])}`);

  const targets = value["targets"];
  if (!isRecord(targets)) issues.push('"targets" must be an object of target name → runtime versions');
  else {
    for (const [name, versions] of Object.entries(targets)) {
      if (!Array.isArray(versions) || !versions.every((version) => typeof version === "string" && version !== "")) issues.push(`targets.${name} must be a list of version strings`);
      else if (new Set(versions).size !== versions.length) issues.push(`targets.${name} lists a version twice`);
    }
  }

  const require = value["require"];
  if (!isRecord(require)) issues.push('"require" must be an object');
  else {
    issues.push(...unknownKeys(require, REQUIRE_KEYS, "require"));
    REQUIRE_KEYS.filter((key) => typeof require[key] !== "boolean").forEach((key) => issues.push(`require.${key} must be true or false`));
  }
  return issues.length > 0 ? { issues } : { policy: value as unknown as GatePolicy };
}

/** Reads and validates a policy file; a missing, unreadable or invalid file is an error, never an empty policy. */
export function loadGatePolicy(path: string, display: string = path): GatePolicy {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch (error: unknown) {
    const reason = error instanceof Error && "code" in error && error.code === "ENOENT" ? "file not found" : `cannot be read (${error instanceof Error ? error.message : String(error)})`;
    throw new Error(`release gate policy ${display}: ${reason}`);
  }
  const checked = checkGatePolicy(value);
  if ("issues" in checked) throw new Error(`release gate policy ${display} is invalid: ${checked.issues.join("; ")}`);
  return checked.policy;
}

// ---- the evaluator

const KIND_ORDER: readonly EntryKind[] = ["target", "runtime", "scenario", "schema", "author-tests", "author-test"];

function compareEntries(a: GateEntry, b: GateEntry): number {
  return (
    KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
    compareText(a.target, b.target) ||
    compareText(a.runtime ?? "", b.runtime ?? "") ||
    compareText(a.id ?? "", b.id ?? "") ||
    compareText(a.file ?? "", b.file ?? "") ||
    compareText(a.test ?? "", b.test ?? "")
  );
}

/** The matrix columns of a runtime: its label, and for a target with an async client the async column too. */
function columnsOf(label: string, async: boolean): string[] {
  return async ? [label, `${label}+async`] : [label];
}

function cell(installed: boolean, outcome: Outcome | undefined): { readonly status: CellStatus; readonly detail?: string } {
  if (!installed) return { status: "not installed" };
  if (outcome === "pass") return { status: "passed" };
  if (outcome === "fail") return { status: "failed" };
  return { status: "skipped", detail: "it ran with no result" };
}

/** A transpiler diagnostic ("SL-S002 `if` is not supported in tests") is unsupported syntax; any other reason is a skip. */
function skipStatus(skip: SkippedTest): CellStatus {
  return /^SL-[A-Z]\d+\b/.test(skip.reason) ? "unsupported" : "skipped";
}

function describe(entry: GateEntry): string {
  const where = [entry.runtime, entry.id, entry.file, entry.test === undefined ? undefined : `"${entry.test}"`].filter((part) => part !== undefined).join(" ");
  return `${entry.kind} ${entry.target}${where === "" ? "" : ` ${where}`}: ${entry.status}${entry.detail === undefined ? "" : ` (${entry.detail})`}`;
}

/** The gate's verdict: every cell of the required matrix, and each way the run falls short of the policy. */
export function evaluateGate(policy: GatePolicy, observed: GateObservation): GateReport {
  const entries: GateEntry[] = [];
  const policyViolations: string[] = [];
  const configured = new Map(observed.targets.map((target) => [target.name, target]));
  const required = Object.entries(policy.targets);

  if (required.length === 0) policyViolations.push("the policy requires no targets");
  [...configured.keys()].filter((name) => policy.targets[name] === undefined).forEach((name) => policyViolations.push(`target ${name} is configured but not in the policy`));
  if (policy.require.scenarios && observed.scenarios.length === 0) policyViolations.push("the policy requires scenarios but the project has none");

  for (const [name, versions] of required) {
    const target = configured.get(name);
    if (target === undefined) {
      entries.push({ kind: "target", target: name, status: "unsupported", detail: "the policy requires it but the project does not configure it" });
      continue;
    }
    const wanted = versions.length === 0 ? [name] : versions.map((version) => `${name}@${version}`);
    const known = new Map(target.runtimes.map((runtime) => [runtime.label, runtime]));
    [...known.keys()].filter((label) => !wanted.includes(label)).forEach((label) => policyViolations.push(`runtime ${label} is tested but not in the policy`));

    for (const label of wanted) {
      const runtime = known.get(label);
      if (runtime === undefined) {
        entries.push({ kind: "runtime", target: name, runtime: label, status: "unsupported", detail: "the policy requires it but the kit does not test it" });
        continue;
      }
      entries.push({ kind: "runtime", target: name, runtime: label, status: runtime.installed ? "passed" : "not installed" });
      if (!policy.require.scenarios) continue;
      for (const column of columnsOf(label, target.async)) {
        for (const id of observed.scenarios) entries.push({ kind: "scenario", target: name, runtime: column, id, ...cell(runtime.installed, observed.scenarioResults.get(`${column}:${id}`)) });
        // Schema round-trips run on the blocking client only.
        if (column === label) for (const id of observed.schemaSamples) entries.push({ kind: "schema", target: name, runtime: column, id, ...cell(runtime.installed, observed.schemaResults.get(`${column}:${id}`)) });
      }
    }

    if (policy.require.authorTests || target.authorTestFiles > 0) {
      const detail = target.authorTestFiles === 0 ? "the project has no author tests" : target.authorTestsPassed === undefined ? "the tests did not run" : undefined;
      const status: CellStatus = detail !== undefined ? "skipped" : target.authorTestsPassed === true ? "passed" : "failed";
      entries.push({ kind: "author-tests", target: name, status, ...(detail === undefined ? {} : { detail }) });
    }
  }

  for (const skip of observed.skippedTests) {
    entries.push({
      kind: "author-test",
      target: skip.target ?? skip.language,
      file: skip.file,
      ...(skip.test === undefined ? {} : { test: skip.test }),
      status: skipStatus(skip),
      detail: skip.reason,
    });
  }

  const sorted = [...entries].sort(compareEntries);
  // Skipped and unsupported author tests are what `zeroSkips` forbids; everything else short of passing always fails.
  const violating = sorted.filter((entry) => entry.status !== "passed" && !(entry.kind === "author-test" && !policy.require.zeroSkips));
  const violations = [...[...policyViolations].sort(compareText), ...violating.map(describe)];
  const counts = Object.fromEntries(CELL_STATUSES.map((status) => [status, sorted.filter((entry) => entry.status === status).length])) as Record<CellStatus, number>;
  return { schemaVersion: GATE_REPORT_VERSION, policyVersion: GATE_POLICY_VERSION, ok: violations.length === 0, counts, entries: sorted, violations };
}

/** The report as one JSON document (stable: sorted, no paths or timestamps). */
export function renderGateJson(report: GateReport): string {
  return JSON.stringify(report, null, 2);
}

/** A short human summary: the counts, then every violation. */
export function renderGateSummary(report: GateReport): string[] {
  const counts = CELL_STATUSES.map((status) => `${report.counts[status]} ${status}`).join(", ");
  return [`release gate ${report.ok ? "passed" : "failed"}: ${counts}`, ...report.violations.map((violation) => `  ✗ ${violation}`)];
}
