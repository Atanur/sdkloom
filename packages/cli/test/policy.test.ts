// The organization policy: its file, where it is found, and what the evaluator makes of the facts about a project
// (spec: issue #46). No project is built here; the integration tests are policy-check.test.ts.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkOrgPolicy, findPolicyFile, loadOrgPolicy, POLICY_ENV, POLICY_FILE, type OrgPolicy } from "../src/policy.ts";
import { evaluatePolicy, renderPolicyJson, renderPolicySummary, type EvaluateOptions, type ProjectFacts } from "../src/policy-rules.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const root = mkdtempSync(join(REPO, ".tmp", "policy-unit-"));
after(() => rmSync(root, { recursive: true, force: true }));

const FULL: OrgPolicy = {
  version: 1,
  name: "acme",
  licenses: { allow: ["Apache-2.0", "MIT"], deny: ["AGPL-3.0-only"] },
  naming: { project: "^[a-z][a-z-]*$", packages: { typescript: "^@acme/[a-z-]+$", "*": "^acme-" } },
  runtimeBaselines: { typescript: { minimum: "18" }, python: { minimum: "3.8" } },
  apiVersioning: { required: true, header: "Acme-Version", pattern: "^\\d{4}-\\d{2}-\\d{2}$", semver: true },
  provenance: { lock: true, sbom: true },
  releaseApprovals: { required: 2, roles: ["security"] },
};

const LOCAL: EvaluateOptions = { mode: "local", requireApprovals: false, source: POLICY_FILE, sha256: "abc" };
const CI: EvaluateOptions = { ...LOCAL, mode: "ci" };

/** A project that meets FULL on every rule. */
function compliant(over: Partial<ProjectFacts> = {}): ProjectFacts {
  return {
    path: ".",
    name: "payments",
    version: "1.2.3",
    license: "Apache-2.0",
    targets: [{ name: "typescript", language: "typescript", packageName: "@acme/payments", range: ">=18", tested: ["18", "24"] }],
    apiVersions: { header: "Acme-Version", values: ["2025-01-01", "2025-06-01"] },
    lockIssues: [],
    sbom: [{ target: "typescript", state: "ok" }],
    approvals: { found: true, release: "1.2.3", approvals: [{ by: "alice", role: "security" }, { by: "bob" }] },
    ...over,
  };
}

/** The facts without one optional field (exactOptionalPropertyTypes forbids setting it to undefined). */
function without(facts: ProjectFacts, key: "license" | "apiVersions"): ProjectFacts {
  const copy: Record<string, unknown> = { ...facts };
  delete copy[key];
  return copy as unknown as ProjectFacts;
}

const rulesOf = (report: ReturnType<typeof evaluatePolicy>, status: string): string[] => report.projects.flatMap((project) => project.results.filter((result) => result.status === status).map((result) => result.rule));

// ---- the policy file

test("a complete policy is valid and a policy needs at least one rule", () => {
  assert.ok("policy" in checkOrgPolicy(FULL));
  assert.deepEqual(checkOrgPolicy({ version: 1 }), { issues: ["the policy defines no rules; add one of licenses, naming, runtimeBaselines, apiVersioning, provenance, releaseApprovals"] });
});

test("an unknown version or key is an error, so a typo cannot loosen the policy", () => {
  const checked = checkOrgPolicy({ version: 2, licences: { allow: ["MIT"] }, licenses: { allow: ["MIT"], alow: [] } });
  assert.ok("issues" in checked);
  assert.deepEqual(checked.issues, ['policy: unknown key "licences"', '"version" must be 1, not 2', 'licenses: unknown key "alow"']);
});

test("each rule section is validated: lists, patterns, versions, booleans and counts", () => {
  const checked = checkOrgPolicy({
    version: 1,
    licenses: { allow: [] },
    naming: { project: "(", packages: { python: 3 } },
    runtimeBaselines: { python: { minimum: "three" }, java: [] },
    apiVersioning: { required: "yes", header: "", pattern: "[" },
    provenance: { sbom: 1 },
    releaseApprovals: { required: 0, roles: [""] },
  });
  assert.ok("issues" in checked);
  const text = checked.issues.join("\n");
  assert.equal(checked.issues.length, 11, text);
  assert.match(text, /licenses\.allow must be a non-empty list/);
  assert.match(text, /naming\.project is not a valid regular expression/);
  assert.match(text, /naming\.packages\.python must be a regular expression string/);
  assert.match(text, /runtimeBaselines\.python\.minimum must be a version/);
  assert.match(text, /runtimeBaselines\.java must be an object/);
  assert.match(text, /apiVersioning\.required must be true or false/);
  assert.match(text, /apiVersioning\.header must be a header name/);
  assert.match(text, /apiVersioning\.pattern is not a valid regular expression/);
  assert.match(text, /provenance\.sbom must be true or false/);
  assert.match(text, /releaseApprovals\.required must be a whole number of at least 1/);
  assert.match(text, /releaseApprovals\.roles must be a list of role names/);
});

test("loading a policy reads and hashes the file; a missing or broken file is an error, never an empty policy", () => {
  const file = join(root, "load.json");
  writeFileSync(file, JSON.stringify(FULL));
  const first = loadOrgPolicy(file);
  assert.equal(first.policy.name, "acme");
  assert.match(first.sha256, /^[0-9a-f]{64}$/);
  writeFileSync(file, JSON.stringify({ ...FULL, name: "acme-2" }));
  assert.ok(loadOrgPolicy(file).sha256 !== first.sha256, "a changed file has a different hash");

  assert.throws(() => loadOrgPolicy(join(root, "nope.json"), "nope.json"), /organization policy nope\.json: file not found/);
  writeFileSync(file, "{ not json");
  assert.throws(() => loadOrgPolicy(file, "load.json"), /organization policy load\.json: cannot be read/);
  writeFileSync(file, JSON.stringify({ version: 1, naming: { packages: { "*": "(" } } }));
  assert.throws(() => loadOrgPolicy(file, "load.json"), /load\.json is invalid: naming\.packages\.\* is not a valid regular expression/);
});

// ---- where the policy is found: one definition for many projects

test("the policy comes from --policy, then the environment, then the nearest sdkloom.policy.json up the tree", () => {
  const workspace = join(root, "workspace");
  const project = join(workspace, "apps", "payments");
  mkdirSync(project, { recursive: true });
  const central = join(root, "central.json");
  assert.equal(findPolicyFile(workspace, "apps/payments", undefined, {}), undefined);

  writeFileSync(join(workspace, POLICY_FILE), "{}");
  assert.equal(findPolicyFile(workspace, "apps/payments", undefined, {}), join(workspace, POLICY_FILE), "a workspace's policy covers the projects below it");
  assert.equal(findPolicyFile(project, ".", undefined, {}), join(workspace, POLICY_FILE));

  writeFileSync(join(project, POLICY_FILE), "{}");
  assert.equal(findPolicyFile(workspace, "apps/payments", undefined, {}), join(project, POLICY_FILE), "the nearest one wins");

  assert.equal(findPolicyFile(workspace, "apps/payments", undefined, { [POLICY_ENV]: central }), central, "the environment names the organization's policy for every job");
  assert.equal(findPolicyFile(workspace, "apps/payments", "../other.json", { [POLICY_ENV]: central }), join(root, "other.json"), "--policy beats the environment");
  assert.equal(findPolicyFile(workspace, "apps/payments", undefined, { [POLICY_ENV]: "" }), join(project, POLICY_FILE), "an empty variable is not a policy");
});

// ---- the rules

test("a project that meets every rule passes, locally and in CI", () => {
  for (const options of [LOCAL, CI]) {
    const report = evaluatePolicy(FULL, [compliant()], options);
    assert.equal(report.ok, true, report.violations.join("\n"));
    assert.deepEqual(report.violations, []);
    assert.deepEqual(report.advisories, []);
    assert.deepEqual(report.counts, { passed: 11, failed: 0, advisory: 0 });
  }
  assert.deepEqual(renderPolicySummary(evaluatePolicy(FULL, [compliant()], LOCAL)), ["organization policy acme passed (local): 11 passed, 0 failed, 0 advisory"]);
});

test("licenses: only approved SPDX ids pass, expressions need one fully approved alternative, deny always wins", () => {
  const verdict = (license: string | undefined, licenses: NonNullable<OrgPolicy["licenses"]> = FULL.licenses as NonNullable<OrgPolicy["licenses"]>): string => {
    const report = evaluatePolicy({ version: 1, licenses }, [license === undefined ? without(compliant(), "license") : compliant({ license })], LOCAL);
    return report.violations[0] ?? "passed";
  };
  assert.equal(verdict("MIT"), "passed");
  assert.equal(verdict("apache-2.0"), "passed", "SPDX ids compare without case");
  assert.equal(verdict("MIT OR GPL-3.0-only"), "passed");
  assert.equal(verdict("(MIT AND Apache-2.0)"), "passed");
  assert.equal(verdict("GPL-2.0-only WITH Classpath-exception-2.0 OR MIT"), "passed");
  assert.equal(verdict("MIT AND GPL-3.0-only"), ". license.approved: MIT AND GPL-3.0-only is not an approved license (approved: Apache-2.0, MIT)");
  assert.equal(verdict("GPL-3.0-only"), ". license.approved: GPL-3.0-only is not an approved license (approved: Apache-2.0, MIT)");
  assert.equal(verdict("MIT OR AGPL-3.0-only"), ". license.approved: MIT OR AGPL-3.0-only carries a denied license: AGPL-3.0-only");
  assert.equal(verdict(undefined), ". license.approved: publish.license is not set in sdkloom.config.ts");
  assert.equal(verdict(undefined, { allow: ["MIT"], required: false }), "passed");
});

test("package naming: the project name and each package by target, then language, then *", () => {
  const targets = [
    { name: "typescript", language: "typescript", packageName: "@acme/payments", range: ">=18", tested: ["18"] },
    { name: "python", language: "python", packageName: "acme-payments", range: ">=3.8", tested: ["3.8"] },
    { name: "python-py27", language: "python", packageName: "payments-py27", range: ">=2.7 <3", tested: ["2.7"] },
  ];
  const report = evaluatePolicy({ version: 1, naming: FULL.naming as NonNullable<OrgPolicy["naming"]> }, [compliant({ name: "Payments", targets })], LOCAL);
  assert.equal(report.ok, false);
  assert.deepEqual(report.violations, [
    ". naming.package python-py27: payments-py27 does not match ^acme-",
    ". naming.project: Payments does not match ^[a-z][a-z-]*$",
  ]);
  assert.equal(report.counts.passed, 2);
});

test("runtime baselines: the supported range must reach the baseline and the baseline must be tested", () => {
  const python = (range: string, tested: string[]): ProjectFacts => compliant({ targets: [{ name: "python", language: "python", packageName: "acme-p", range, tested }] });
  const policy: OrgPolicy = { version: 1, runtimeBaselines: FULL.runtimeBaselines as NonNullable<OrgPolicy["runtimeBaselines"]> };
  assert.equal(evaluatePolicy(policy, [python(">=3.8", ["3.8", "3.15"])], LOCAL).ok, true);
  assert.equal(evaluatePolicy(policy, [python(">=3.6", ["3.6", "3.15"])], LOCAL).ok, true, "supporting more than the baseline is fine");
  assert.deepEqual(evaluatePolicy(policy, [python(">=3.10", ["3.10", "3.15"])], LOCAL).violations, [
    ". runtime.baseline python: supports >=3.10 but must run on 3.8; 3.8 is not tested (oldest tested: 3.10)",
  ]);
  assert.deepEqual(evaluatePolicy(policy, [python(">=3.8", ["3.15"])], LOCAL).violations, [". runtime.baseline python: 3.8 is not tested (oldest tested: 3.15)"]);
  assert.deepEqual(evaluatePolicy(policy, [python("<4", [])], LOCAL).violations, [". runtime.baseline python: <4 has no lower bound to compare with 3.8; 3.8 is not tested (oldest tested: none)"]);
  // Versions compare number by number: 3.10 is newer than 3.9.
  assert.equal(evaluatePolicy({ version: 1, runtimeBaselines: { python: { minimum: "3.9" } } }, [python(">=3.10", ["3.10"])], LOCAL).ok, false);
  // A target the policy has no baseline for is not judged.
  assert.deepEqual(evaluatePolicy(policy, [compliant({ targets: [{ name: "go", language: "go", packageName: "g", range: ">=1.20", tested: ["1.20"] }] })], LOCAL).projects[0]?.results, []);
});

test("API versioning: declared versions, the header, the version format and the SDK's own semantic version", () => {
  const policy: OrgPolicy = { version: 1, apiVersioning: FULL.apiVersioning as NonNullable<OrgPolicy["apiVersioning"]> };
  assert.equal(evaluatePolicy(policy, [compliant()], LOCAL).counts.passed, 4);

  const bad = evaluatePolicy(policy, [compliant({ version: "1.2", apiVersions: { header: "X-Api-Version", values: ["v1", "2025-01-01"] } })], LOCAL);
  assert.deepEqual(bad.violations, [
    ". api-versioning.header: the version is sent in X-Api-Version, not Acme-Version",
    ". api-versioning.pattern: v1 does not match ^\\d{4}-\\d{2}-\\d{2}$",
    ". api-versioning.sdk-version: 1.2 is not a semantic version",
  ]);
  const none = evaluatePolicy(policy, [without(compliant(), "apiVersions")], LOCAL);
  assert.deepEqual(none.violations, [". api-versioning.declared: the SDK declares no apiVersions"]);
  assert.equal(evaluatePolicy({ version: 1, apiVersioning: { required: true } }, [compliant({ apiVersions: { header: "Acme-Version", values: [] } })], LOCAL).ok, false);
  assert.equal(evaluatePolicy({ version: 1, apiVersioning: { semver: true } }, [compliant({ version: "2.0.0-rc.1+build.5" })], LOCAL).ok, true);
});

test("provenance: the generated code must match the lock, always; SBOMs are enforced in CI and advisory locally", () => {
  const policy: OrgPolicy = { version: 1, provenance: { lock: true, sbom: true } };
  const drifted = compliant({ lockIssues: ["generated/typescript/index.ts is out of date; run sdkloom build"], sbom: [{ target: "typescript", state: "missing" }, { target: "python", state: "stale" }] });

  const local = evaluatePolicy(policy, [drifted], LOCAL);
  assert.equal(local.ok, false, "a lock mismatch fails locally too");
  assert.deepEqual(local.violations, [". provenance.lock: generated/typescript/index.ts is out of date; run sdkloom build"]);
  assert.deepEqual(local.advisories, [
    ". provenance.sbom python: dist/python/bom.cdx.json does not name the current lock; run sdkloom publish --dry-run again",
    ". provenance.sbom typescript: dist/typescript/bom.cdx.json is missing; sdkloom publish --dry-run writes it",
  ]);

  const ci = evaluatePolicy(policy, [drifted], CI);
  assert.equal(ci.violations.length, 3);
  assert.deepEqual(ci.advisories, []);

  const sbomOnly = compliant({ sbom: [{ target: "typescript", state: "missing" }] });
  assert.equal(evaluatePolicy(policy, [sbomOnly], LOCAL).ok, true, "a missing SBOM never fails a local run");
  assert.equal(evaluatePolicy({ version: 1, provenance: { lock: false, sbom: true } }, [drifted], LOCAL).violations.length, 0, "lock: false leaves the lock unchecked");
  assert.match(evaluatePolicy(policy, [compliant({ lockIssues: ["a", "b", "c", "d", "e"] })], LOCAL).violations[0] ?? "", /a; b; c; and 2 more$/);
});

test("release approvals: counted per person, per role and per release; advisory locally, enforced by --ci or --require-approvals", () => {
  const policy: OrgPolicy = { version: 1, releaseApprovals: { required: 2, roles: ["security"] } };
  const missing = compliant({ approvals: { found: false, approvals: [] } });
  const oneRole = compliant({ approvals: { found: true, release: "1.2.3", approvals: [{ by: "alice" }, { by: "alice", role: "platform" }] } });
  const stale = compliant({ approvals: { found: true, release: "1.2.2", approvals: [{ by: "alice", role: "security" }, { by: "bob" }] } });
  const broken = compliant({ approvals: { found: true, approvals: [], problem: "sdkloom.approvals.json: cannot be read (boom)" } });

  assert.equal(evaluatePolicy(policy, [compliant()], LOCAL).counts.passed, 1);
  assert.equal(evaluatePolicy(policy, [compliant()], CI).counts.passed, 1);

  for (const facts of [missing, oneRole, stale, broken]) {
    const local = evaluatePolicy(policy, [facts], LOCAL);
    assert.equal(local.ok, true, "a local run only advises");
    assert.equal(local.advisories.length, 1);
    assert.equal(local.approvalsEnforced, false);
    const required = evaluatePolicy(policy, [facts], { ...LOCAL, requireApprovals: true });
    assert.equal(required.ok, false, "--require-approvals enforces approvals without CI");
    assert.equal(required.mode, "local");
    assert.equal(required.approvalsEnforced, true);
    assert.equal(evaluatePolicy(policy, [facts], CI).ok, false);
  }
  const detail = (facts: ProjectFacts): string => evaluatePolicy(policy, [facts], CI).violations[0] ?? "";
  assert.equal(detail(missing), ". release.approvals: no approvals recorded; add sdkloom.approvals.json or pass --approvals <file>");
  assert.equal(detail(oneRole), ". release.approvals: 1 of 2 required approvals; no approval from role security");
  assert.equal(detail(stale), ". release.approvals: the approvals are for release 1.2.2, not 1.2.3");
  assert.equal(detail(broken), ". release.approvals: sdkloom.approvals.json: cannot be read (boom)");
});

test("a project that could not be loaded fails with its reason and nothing else is judged", () => {
  const broken: ProjectFacts = { path: "apps/x", targets: [], lockIssues: [], sbom: [], approvals: { found: false, approvals: [] }, loadError: "sdkloom.config.ts not found in /x" };
  const report = evaluatePolicy(FULL, [broken], LOCAL);
  assert.equal(report.ok, false);
  assert.deepEqual(report.violations, ["apps/x project.load: sdkloom.config.ts not found in /x"]);
  assert.deepEqual(report.counts, { passed: 0, failed: 1, advisory: 0 });
});

// ---- the machine-readable report

test("the report is one stable JSON document: sorted, same bytes for the same facts, no timestamps", () => {
  const worse = compliant({ path: "b/payments", license: "GPL-3.0-only", approvals: { found: false, approvals: [] } });
  const forward = renderPolicyJson(evaluatePolicy(FULL, [compliant({ path: "a/billing" }), worse], LOCAL));
  const backward = renderPolicyJson(evaluatePolicy(FULL, [worse, compliant({ path: "a/billing" })], LOCAL));
  assert.equal(forward, backward, "the order the projects are given in does not matter");

  const report = JSON.parse(forward) as ReturnType<typeof evaluatePolicy>;
  assert.deepEqual(Object.keys(report), ["schemaVersion", "policyVersion", "mode", "approvalsEnforced", "ok", "policy", "counts", "projects", "violations", "advisories"]);
  assert.deepEqual(report.policy, { name: "acme", source: POLICY_FILE, sha256: "abc" });
  assert.deepEqual(report.projects.map((project) => project.path), ["a/billing", "b/payments"]);
  assert.deepEqual(Object.keys(report.projects[0]?.results[0] ?? {}), ["rule", "status", "detail"]);
  const rules = report.projects[1]?.results.map((result) => `${result.rule}/${result.target ?? ""}`) ?? [];
  assert.deepEqual(rules, [...rules].sort(), "results sort by rule, then target");
  assert.deepEqual(rulesOf(report, "failed"), ["license.approved"]);
  assert.deepEqual(rulesOf(report, "advisory"), ["release.approvals"]);
  assert.doesNotMatch(forward, /\d{4}-\d{2}-\d{2}T|\/Users\//, "no timestamps and no machine paths");
  assert.deepEqual(report.violations, ["b/payments license.approved: GPL-3.0-only is not an approved license (approved: Apache-2.0, MIT)"]);
});
