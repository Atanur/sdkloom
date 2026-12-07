// The organization policy's evaluator: pure functions from a policy and the facts gathered about each project
// (policy-facts.ts) to a report. Every rule yields one result per project or per target with a status:
//   passed     the project meets the rule
//   failed     it does not; the check exits 1
//   advisory   it does not, but this run does not enforce the rule: release approvals and SBOMs need `--ci`, and a local
//              run (no CI, no dist/, no approvers at hand) reports them without failing
// A rule the policy does not define produces no result. Statuses and rule ids are part of the machine-readable format.

import { compareText } from "./io.ts";
import { patternOf, POLICY_VERSION, type ApprovalPolicy, type ApiVersioningPolicy, type LicensePolicy, type NamingPolicy, type OrgPolicy, type RuntimeBaseline } from "./policy.ts";

export const POLICY_REPORT_VERSION = 1;

export type PolicyStatus = "passed" | "failed" | "advisory";
export const POLICY_STATUSES: readonly PolicyStatus[] = ["passed", "failed", "advisory"];

// ---- the facts: what the checker observed about one project, with no further file access needed to judge it

export interface TargetFacts {
  /** The target's name: "typescript", or "python-py27" for a variant. */
  readonly name: string;
  readonly language: string;
  readonly packageName: string;
  /** The kit line's supported range, e.g. ">=3.8". */
  readonly range: string;
  /** The runtime versions the kit line is tested on, e.g. ["3.8", "3.15"]. */
  readonly tested: readonly string[];
}

export type SbomState = "ok" | "missing" | "stale";

export interface ApprovalEntry {
  readonly by: string;
  readonly role?: string;
}

export interface ApprovalFacts {
  /** An approvals file exists. */
  readonly found: boolean;
  /** The release (SDK version) the approvals were given for. */
  readonly release?: string;
  readonly approvals: readonly ApprovalEntry[];
  /** The approvals file exists but cannot be used. */
  readonly problem?: string;
}

export interface ProjectFacts {
  /** The project's directory relative to where the check ran, "/"-separated; "." for that directory itself. */
  readonly path: string;
  readonly name?: string;
  readonly version?: string;
  /** `publish.license` of sdkloom.config.ts. */
  readonly license?: string;
  /** The project could not be loaded; no rule is judged. */
  readonly loadError?: string;
  readonly targets: readonly TargetFacts[];
  readonly apiVersions?: { readonly header: string; readonly values: readonly string[] };
  /** Why the generated code does not match sdkloom.lock.json (a missing, stale or edited file); empty when it does. */
  readonly lockIssues: readonly string[];
  readonly sbom: readonly { readonly target: string; readonly state: SbomState }[];
  readonly approvals: ApprovalFacts;
}

// ---- the report

export interface PolicyResult {
  /** "<category>.<rule>", e.g. "license.approved" or "provenance.lock". */
  readonly rule: string;
  readonly status: PolicyStatus;
  readonly target?: string;
  readonly detail: string;
}

export interface ProjectReport {
  readonly path: string;
  readonly name?: string;
  readonly version?: string;
  readonly results: readonly PolicyResult[];
}

export interface PolicyReport {
  readonly schemaVersion: typeof POLICY_REPORT_VERSION;
  readonly policyVersion: typeof POLICY_VERSION;
  /** "ci" enforces everything; "local" leaves SBOMs and release approvals advisory unless --require-approvals. */
  readonly mode: "local" | "ci";
  /** Release approvals fail the check instead of advising. */
  readonly approvalsEnforced: boolean;
  /** True only when no result failed; advisories never fail a check. */
  readonly ok: boolean;
  readonly policy: { readonly name?: string; readonly source: string; readonly sha256: string };
  readonly counts: Readonly<Record<PolicyStatus, number>>;
  readonly projects: readonly ProjectReport[];
  readonly violations: readonly string[];
  readonly advisories: readonly string[];
}

export interface EvaluateOptions {
  readonly mode: "local" | "ci";
  /** Enforce release approvals without the rest of CI (`--require-approvals`). */
  readonly requireApprovals: boolean;
  /** Where the policy came from (a relative path); with its hash, it says which rules were applied. */
  readonly source: string;
  readonly sha256: string;
}

const pass = (rule: string, detail: string, target?: string): PolicyResult => ({ rule, status: "passed", ...(target === undefined ? {} : { target }), detail });
const fail = (rule: string, detail: string, target?: string): PolicyResult => ({ rule, status: "failed", ...(target === undefined ? {} : { target }), detail });
const judge = (problems: readonly string[], enforced: boolean, rule: string, ok: string, target?: string): PolicyResult =>
  problems.length === 0 ? pass(rule, ok, target) : { rule, status: enforced ? "failed" : "advisory", ...(target === undefined ? {} : { target }), detail: problems.join("; ") };

// ---- licenses

/** The SPDX ids in an expression, without operators, parentheses and `WITH` exceptions. */
function licenseIds(expression: string): string[] {
  return expression.replace(/\s+WITH\s+\S+/gi, "").replace(/[()]/g, " ").split(/\s+/).filter((token) => token !== "" && !/^(AND|OR)$/i.test(token));
}

/** An expression is allowed when one of its OR alternatives has only allowed ids; SPDX ids compare without case. */
function licenseProblem(expression: string, policy: LicensePolicy): string | undefined {
  const allowed = new Set(policy.allow.map((id) => id.toLowerCase()));
  const denied = new Set((policy.deny ?? []).map((id) => id.toLowerCase()));
  const blocked = licenseIds(expression).filter((id) => denied.has(id.toLowerCase()));
  if (blocked.length > 0) return `${expression} carries a denied license: ${blocked.join(", ")}`;
  const alternatives = expression.replace(/\s+WITH\s+\S+/gi, "").replace(/[()]/g, " ").split(/\s+OR\s+/i);
  const ok = alternatives.some((alternative) => licenseIds(alternative).every((id) => allowed.has(id.toLowerCase())));
  return ok ? undefined : `${expression} is not an approved license (approved: ${[...policy.allow].sort(compareText).join(", ")})`;
}

function licenseResults(policy: LicensePolicy, facts: ProjectFacts): PolicyResult[] {
  if (facts.license === undefined) return [policy.required === false ? pass("license.approved", "no license is declared and the policy does not require one") : fail("license.approved", "publish.license is not set in sdkloom.config.ts")];
  const problem = licenseProblem(facts.license, policy);
  return [problem === undefined ? pass("license.approved", facts.license) : fail("license.approved", problem)];
}

// ---- naming

function nameResult(rule: string, name: string, source: string, target?: string): PolicyResult {
  const pattern = patternOf(source);
  if (typeof pattern === "string") return fail(rule, `the pattern ${source} is not a regular expression`, target);
  return pattern.test(name) ? pass(rule, name, target) : fail(rule, `${name} does not match ${source}`, target);
}

function namingResults(policy: NamingPolicy, facts: ProjectFacts): PolicyResult[] {
  const results: PolicyResult[] = [];
  if (policy.project !== undefined) results.push(nameResult("naming.project", facts.name ?? "", policy.project));
  const packages = policy.packages ?? {};
  for (const target of facts.targets) {
    const source = packages[target.name] ?? packages[target.language] ?? packages["*"];
    if (source !== undefined) results.push(nameResult("naming.package", target.packageName, source, target.name));
  }
  return results;
}

// ---- runtime baselines

function compareVersions(a: string, b: string): number {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** Why the target does not reach the baseline: its supported range must start at or below it, and it must be tested there. */
function baselineProblems(target: TargetFacts, baseline: RuntimeBaseline): string[] {
  const problems: string[] = [];
  const lower = /(?:^|\s)>=\s*(\d+(?:\.\d+)*)/.exec(target.range)?.[1];
  if (lower === undefined) problems.push(`${target.range} has no lower bound to compare with ${baseline.minimum}`);
  else if (compareVersions(lower, baseline.minimum) > 0) problems.push(`supports ${target.range} but must run on ${baseline.minimum}`);
  const oldest = [...target.tested].sort(compareVersions)[0];
  if (oldest === undefined || compareVersions(oldest, baseline.minimum) > 0) problems.push(`${baseline.minimum} is not tested (oldest tested: ${oldest ?? "none"})`);
  return problems;
}

function baselineResults(policy: Readonly<Record<string, RuntimeBaseline>>, facts: ProjectFacts): PolicyResult[] {
  return facts.targets.flatMap((target) => {
    const baseline = policy[target.name] ?? policy[target.language];
    if (baseline === undefined) return [];
    const problems = baselineProblems(target, baseline);
    return [problems.length === 0 ? pass("runtime.baseline", `${target.range}, tested on ${target.tested.join(", ")}`, target.name) : fail("runtime.baseline", problems.join("; "), target.name)];
  });
}

// ---- API versioning

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function apiVersioningResults(policy: ApiVersioningPolicy, facts: ProjectFacts): PolicyResult[] {
  const results: PolicyResult[] = [];
  const declared = facts.apiVersions;
  if (policy.required === true) results.push(declared === undefined || declared.values.length === 0 ? fail("api-versioning.declared", "the SDK declares no apiVersions") : pass("api-versioning.declared", declared.values.join(", ")));
  if (declared !== undefined && policy.header !== undefined) {
    results.push(declared.header.toLowerCase() === policy.header.toLowerCase() ? pass("api-versioning.header", declared.header) : fail("api-versioning.header", `the version is sent in ${declared.header}, not ${policy.header}`));
  }
  if (declared !== undefined && policy.pattern !== undefined) {
    const pattern = patternOf(policy.pattern);
    const bad = typeof pattern === "string" ? declared.values : declared.values.filter((value) => !pattern.test(value));
    results.push(bad.length === 0 ? pass("api-versioning.pattern", declared.values.join(", ")) : fail("api-versioning.pattern", `${bad.join(", ")} does not match ${policy.pattern}`));
  }
  if (policy.semver === true) results.push(facts.version !== undefined && SEMVER.test(facts.version) ? pass("api-versioning.sdk-version", facts.version) : fail("api-versioning.sdk-version", `${facts.version ?? "no version"} is not a semantic version`));
  return results;
}

// ---- provenance

function provenanceResults(policy: NonNullable<OrgPolicy["provenance"]>, facts: ProjectFacts, enforceSbom: boolean): PolicyResult[] {
  const results: PolicyResult[] = [];
  if (policy.lock !== false) {
    results.push(facts.lockIssues.length === 0 ? pass("provenance.lock", "the generated code matches sdkloom.lock.json") : fail("provenance.lock", facts.lockIssues.slice(0, 3).join("; ") + (facts.lockIssues.length > 3 ? `; and ${facts.lockIssues.length - 3} more` : "")));
  }
  if (policy.sbom === true) {
    for (const { target, state } of facts.sbom) {
      const problem = state === "missing" ? [`dist/${target}/bom.cdx.json is missing; sdkloom publish --dry-run writes it`] : state === "stale" ? [`dist/${target}/bom.cdx.json does not name the current lock; run sdkloom publish --dry-run again`] : [];
      results.push(judge(problem, enforceSbom, "provenance.sbom", `dist/${target}/bom.cdx.json names the current lock`, target));
    }
  }
  return results;
}

// ---- release approvals

function approvalProblems(policy: ApprovalPolicy, facts: ProjectFacts): string[] {
  const { found, problem, release, approvals } = facts.approvals;
  if (!found) return ["no approvals recorded; add sdkloom.approvals.json or pass --approvals <file>"];
  if (problem !== undefined) return [problem];
  const problems: string[] = [];
  if (release !== facts.version) problems.push(`the approvals are for release ${release ?? "(none)"}, not ${facts.version ?? "this version"}`);
  const people = new Set(approvals.map((approval) => approval.by));
  if (people.size < policy.required) problems.push(`${people.size} of ${policy.required} required approvals`);
  const roles = new Set(approvals.flatMap((approval) => (approval.role === undefined ? [] : [approval.role])));
  (policy.roles ?? []).filter((role) => !roles.has(role)).forEach((role) => problems.push(`no approval from role ${role}`));
  return problems;
}

function approvalResults(policy: ApprovalPolicy, facts: ProjectFacts, enforced: boolean): PolicyResult[] {
  const people = new Set(facts.approvals.approvals.map((approval) => approval.by));
  return [judge(approvalProblems(policy, facts), enforced, "release.approvals", `${people.size} approvals for ${facts.version ?? "this release"}`)];
}

// ---- the evaluator

function compareResults(a: PolicyResult, b: PolicyResult): number {
  return compareText(a.rule, b.rule) || compareText(a.target ?? "", b.target ?? "") || compareText(a.detail, b.detail);
}

function projectResults(policy: OrgPolicy, facts: ProjectFacts, options: EvaluateOptions): PolicyResult[] {
  if (facts.loadError !== undefined) return [fail("project.load", facts.loadError)];
  const approvalsEnforced = options.mode === "ci" || options.requireApprovals;
  return [
    ...(policy.licenses === undefined ? [] : licenseResults(policy.licenses, facts)),
    ...(policy.naming === undefined ? [] : namingResults(policy.naming, facts)),
    ...(policy.runtimeBaselines === undefined ? [] : baselineResults(policy.runtimeBaselines, facts)),
    ...(policy.apiVersioning === undefined ? [] : apiVersioningResults(policy.apiVersioning, facts)),
    ...(policy.provenance === undefined ? [] : provenanceResults(policy.provenance, facts, options.mode === "ci")),
    ...(policy.releaseApprovals === undefined ? [] : approvalResults(policy.releaseApprovals, facts, approvalsEnforced)),
  ].sort(compareResults);
}

function describe(project: ProjectFacts, result: PolicyResult): string {
  return `${project.path} ${result.rule}${result.target === undefined ? "" : ` ${result.target}`}: ${result.detail}`;
}

/** The policy's verdict on every project: each rule's result, the counts, and the violations and advisories as text. */
export function evaluatePolicy(policy: OrgPolicy, projects: readonly ProjectFacts[], options: EvaluateOptions): PolicyReport {
  const sorted = [...projects].sort((a, b) => compareText(a.path, b.path));
  const judged = sorted.map((facts) => ({ facts, results: projectResults(policy, facts, options) }));
  const all = judged.flatMap(({ facts, results }) => results.map((result) => ({ facts, result })));
  const textOf = (status: PolicyStatus): string[] => all.filter(({ result }) => result.status === status).map(({ facts, result }) => describe(facts, result));
  const counts = Object.fromEntries(POLICY_STATUSES.map((status) => [status, all.filter(({ result }) => result.status === status).length])) as Record<PolicyStatus, number>;
  return {
    schemaVersion: POLICY_REPORT_VERSION,
    policyVersion: POLICY_VERSION,
    mode: options.mode,
    approvalsEnforced: options.mode === "ci" || options.requireApprovals,
    ok: counts.failed === 0,
    policy: { ...(policy.name === undefined ? {} : { name: policy.name }), source: options.source, sha256: options.sha256 },
    counts,
    projects: judged.map(({ facts, results }) => ({ path: facts.path, ...(facts.name === undefined ? {} : { name: facts.name }), ...(facts.version === undefined ? {} : { version: facts.version }), results })),
    violations: textOf("failed"),
    advisories: textOf("advisory"),
  };
}

/** The report as one JSON document (stable: sorted, no absolute paths, no timestamps). */
export function renderPolicyJson(report: PolicyReport): string {
  return JSON.stringify(report, null, 2);
}

/** A short human summary: the counts, every violation, then every advisory. */
export function renderPolicySummary(report: PolicyReport): string[] {
  const counts = POLICY_STATUSES.map((status) => `${report.counts[status]} ${status}`).join(", ");
  return [
    `organization policy ${report.policy.name === undefined ? "" : `${report.policy.name} `}${report.ok ? "passed" : "failed"} (${report.mode}): ${counts}`,
    ...report.violations.map((violation) => `  ✗ ${violation}`),
    ...report.advisories.map((advisory) => `  ! ${advisory}${report.mode === "ci" ? "" : " (advisory: not enforced in a local run)"}`),
  ];
}
