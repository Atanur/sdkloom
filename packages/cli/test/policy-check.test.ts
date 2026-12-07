// `sdkloom policy check` on real projects: one policy applied across a workspace, the local run against the CI run, and
// the machine-readable audit report (spec: issue #46). The rules themselves are tested in policy.test.ts.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { cycloneDx } from "@sdkloom/packager";
import { hasPolicy } from "../src/commands/policy.ts";
import { run } from "../src/run.ts";
import type { PolicyReport } from "../src/policy-rules.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const root = mkdtempSync(join(REPO, ".tmp", "policy-check-"));
after(() => rmSync(root, { recursive: true, force: true }));
const env = process.env as unknown as Record<string, string | undefined>;
delete env["SDKLOOM_POLICY"];

const POLICY = {
  version: 1,
  name: "acme",
  licenses: { allow: ["Apache-2.0", "MIT"] },
  naming: { project: "^[a-z]+$", packages: { typescript: "^@acme/[a-z]+$" } },
  runtimeBaselines: { typescript: { minimum: "18" } },
  apiVersioning: { required: true, header: "Acme-Version", pattern: "^\\d{4}-\\d{2}-\\d{2}$", semver: true },
  provenance: { lock: true, sbom: true },
  releaseApprovals: { required: 2, roles: ["security"] },
};

interface Result {
  readonly code: number;
  readonly out: string[];
  readonly err: string[];
}

async function sdkloom(cwd: string, ...argv: string[]): Promise<Result> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, { cwd, out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out, err };
}

const report = (result: Result): PolicyReport => JSON.parse(result.out.join("\n")) as PolicyReport;

interface ProjectOptions {
  readonly license?: string;
  readonly pkg?: string;
  readonly apiVersions?: boolean;
}

/** A built project: a TypeScript SDK with a license, an npm package name and dated API versions, unless told otherwise. */
async function project(dir: string, options: ProjectOptions = {}): Promise<string> {
  mkdirSync(dir, { recursive: true });
  assert.equal((await sdkloom(dir, "init")).code, 0);
  const config = join(dir, "sdkloom.config.ts");
  const license = options.license ?? "Apache-2.0";
  writeFileSync(config, readFileSync(config, "utf8").replace('typescript: { package: "petstore-sdk" } },', `typescript: { package: "${options.pkg ?? "@acme/payments"}" } },\n  publish: { license: "${license}" },`));
  if (options.apiVersions !== false) {
    const source = join(dir, "sdk", "index.ts");
    writeFileSync(source, readFileSync(source, "utf8").replace("use: [bearer],", 'use: [bearer],\n  apiVersions: { header: "acme-version", values: ["2025-01-01", "2025-06-01"] },'));
  }
  const built = await sdkloom(dir, "build");
  assert.equal(built.code, 0, built.err.join("\n"));
  return dir;
}

function approve(dir: string, release: string, approvals: readonly { by: string; role?: string }[]): void {
  writeFileSync(join(dir, "sdkloom.approvals.json"), JSON.stringify({ version: 1, release, approvals }));
}

/** The SBOM `sdkloom publish` writes, without uploading anything. */
function writeSbom(dir: string): void {
  const lock = JSON.parse(readFileSync(join(dir, "sdkloom.lock.json"), "utf8")) as { targets: { typescript: { output: { sha256: string } } } };
  const path = join(dir, "dist", "typescript", "bom.cdx.json");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, cycloneDx({ name: "@acme/payments", version: "0.1.0", purl: "pkg:npm/%40acme/payments@0.1.0", license: "Apache-2.0", kit: { name: "typescript", version: "0.1.0" }, lockSha256: lock.targets.typescript.output.sha256, sdkloomVersion: "0.2.0" }));
}

function writePolicy(path: string, policy: object = POLICY): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(policy));
  return path;
}

test("a compliant project passes the policy in CI and the report is machine-readable", async () => {
  const dir = await project(join(root, "compliant"));
  writePolicy(join(dir, "sdkloom.policy.json"));
  approve(dir, "0.1.0", [{ by: "alice", role: "security" }, { by: "bob" }]);
  writeSbom(dir);

  const result = await sdkloom(dir, "policy", "check", "--ci", "--json");

  assert.equal(result.code, 0, result.out.join("\n") + result.err.join("\n"));
  const parsed = report(result);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.mode, "ci");
  assert.deepEqual(parsed.counts, { passed: 11, failed: 0, advisory: 0 });
  assert.deepEqual(parsed.projects.map((entry) => [entry.path, entry.name, entry.version]), [[".", "petstore", "0.1.0"]]);
  assert.equal(parsed.policy.source, "sdkloom.policy.json");
  assert.deepEqual(parsed.projects[0]?.results.map((entry) => entry.rule), [
    "api-versioning.declared", "api-versioning.header", "api-versioning.pattern", "api-versioning.sdk-version",
    "license.approved", "naming.package", "naming.project", "provenance.lock", "provenance.sbom", "release.approvals", "runtime.baseline",
  ]);

  const text = await sdkloom(dir, "policy", "check", "--ci");
  assert.deepEqual(text.out, ["organization policy acme passed (ci): 11 passed, 0 failed, 0 advisory"]);
});

test("a local run leaves SBOMs and release approvals advisory; --require-approvals and --ci enforce them", async () => {
  const dir = await project(join(root, "local"));
  writePolicy(join(dir, "sdkloom.policy.json"));

  const local = await sdkloom(dir, "policy", "check");
  assert.equal(local.code, 0, "day-to-day development needs neither dist/ nor approvers");
  assert.match(local.out[0] ?? "", /^organization policy acme passed \(local\): 9 passed, 0 failed, 2 advisory$/);
  assert.match(local.out.join("\n"), /! \. provenance\.sbom typescript: dist\/typescript\/bom\.cdx\.json is missing; sdkloom publish --dry-run writes it \(advisory: not enforced in a local run\)/);
  assert.match(local.out.join("\n"), /! \. release\.approvals: no approvals recorded; add sdkloom\.approvals\.json or pass --approvals <file> \(advisory/);

  const approvals = await sdkloom(dir, "policy", "check", "--require-approvals", "--json");
  assert.equal(approvals.code, 1);
  assert.deepEqual(report(approvals).violations, [". release.approvals: no approvals recorded; add sdkloom.approvals.json or pass --approvals <file>"]);
  assert.equal(report(approvals).mode, "local");
  assert.equal(report(approvals).counts.advisory, 1, "the SBOM is still advisory");

  const ci = await sdkloom(dir, "policy", "check", "--ci", "--json");
  assert.equal(ci.code, 1);
  assert.equal(report(ci).violations.length, 2);
  assert.equal(report(ci).counts.advisory, 0);

  approve(dir, "0.1.0", [{ by: "alice", role: "security" }, { by: "bob" }]);
  writeSbom(dir);
  assert.equal((await sdkloom(dir, "policy", "check", "--ci")).code, 0);
  approve(dir, "0.0.9", [{ by: "alice", role: "security" }, { by: "bob" }]);
  const stale = await sdkloom(dir, "policy", "check", "--ci", "--json");
  assert.deepEqual(report(stale).violations, [". release.approvals: the approvals are for release 0.0.9, not 0.1.0"]);
});

test("one policy applies to every project of a workspace, found above them, and each failure names its project", async () => {
  const workspace = join(root, "workspace");
  writePolicy(join(workspace, "sdkloom.policy.json"));
  await project(join(workspace, "apps", "good"));
  await project(join(workspace, "apps", "copyleft"), { license: "GPL-3.0-only" });
  await project(join(workspace, "apps", "misnamed"), { pkg: "payments-sdk" });
  await project(join(workspace, "apps", "unversioned"), { apiVersions: false });
  const drifted = await project(join(workspace, "apps", "drifted"));
  const edited = join(drifted, "generated", "typescript", "package.json");
  writeFileSync(edited, `${readFileSync(edited, "utf8")} `);
  mkdirSync(join(workspace, "apps", "empty"), { recursive: true });

  const projects = ["apps/good", "apps/copyleft", "apps/misnamed", "apps/unversioned", "apps/drifted", "apps/empty"];
  const result = await sdkloom(workspace, "policy", "check", ...projects, "--json");

  assert.equal(result.code, 1);
  const parsed = report(result);
  assert.equal(parsed.policy.source, "sdkloom.policy.json", "the workspace's policy was found from the first project");
  assert.deepEqual(parsed.projects.map((entry) => entry.path), [...projects].sort());
  assert.deepEqual(parsed.violations, [
    "apps/copyleft license.approved: GPL-3.0-only is not an approved license (approved: Apache-2.0, MIT)",
    "apps/drifted provenance.lock: generated/typescript: modified: package.json",
    'apps/empty project.load: sdkloom.config.ts not found in apps/empty; run "sdkloom init" to create a project',
    "apps/misnamed naming.package typescript: payments-sdk does not match ^@acme/[a-z]+$",
    "apps/unversioned api-versioning.declared: the SDK declares no apiVersions",
  ]);
  assert.deepEqual(parsed.advisories.filter((line) => line.startsWith("apps/good")), [
    "apps/good provenance.sbom typescript: dist/typescript/bom.cdx.json is missing; sdkloom publish --dry-run writes it",
    "apps/good release.approvals: no approvals recorded; add sdkloom.approvals.json or pass --approvals <file>",
  ]);

  const inside = await sdkloom(join(workspace, "apps", "good"), "policy", "check", "--json");
  assert.equal(inside.code, 0, "from inside a project the same workspace policy applies");
  assert.equal(report(inside).policy.source, "../../sdkloom.policy.json");
  assert.equal(report(inside).policy.sha256, parsed.policy.sha256);
});

test("a runtime baseline fails when the SDK stops short of it, and the unchanged baseline passes", async () => {
  const dir = await project(join(root, "baseline"));
  const lenient = writePolicy(join(root, "baseline-lenient.json"), { version: 1, runtimeBaselines: { typescript: { minimum: "20" } } });
  const strict = writePolicy(join(root, "baseline-strict.json"), { version: 1, runtimeBaselines: { typescript: { minimum: "16" } } });

  assert.equal((await sdkloom(dir, "policy", "check", "--policy", lenient)).code, 0, "the SDK supports >=18 and tests 18 and 24");
  const result = await sdkloom(dir, "policy", "check", "--policy", strict, "--json");
  assert.equal(result.code, 1);
  assert.deepEqual(report(result).violations, [". runtime.baseline typescript: supports >=18 but must run on 16; 16 is not tested (oldest tested: 18)"]);
});

test("--policy beats $SDKLOOM_POLICY, which beats the policy next to the project", async () => {
  const dir = await project(join(root, "precedence"));
  writePolicy(join(dir, "sdkloom.policy.json"), { version: 1, name: "local-file", licenses: { allow: ["MIT"] } });
  const central = writePolicy(join(root, "central.json"), { version: 1, name: "central", licenses: { allow: ["Apache-2.0"] } });
  const flag = writePolicy(join(root, "flag.json"), { version: 1, name: "flag", licenses: { allow: ["BSD-3-Clause"] } });

  const nearest = await sdkloom(dir, "policy", "check", "--json");
  assert.deepEqual([nearest.code, report(nearest).policy.name], [1, "local-file"]);

  env["SDKLOOM_POLICY"] = central;
  try {
    const fromEnv = await sdkloom(dir, "policy", "check", "--json");
    assert.deepEqual([fromEnv.code, report(fromEnv).policy.name], [0, "central"], "the organization's policy applies without any flag");
    assert.equal(hasPolicy(dir), true);
    const fromFlag = await sdkloom(dir, "policy", "check", "--policy", flag, "--json");
    assert.deepEqual([fromFlag.code, report(fromFlag).policy.name], [1, "flag"]);
  } finally {
    delete env["SDKLOOM_POLICY"];
  }
  assert.equal(hasPolicy(join(root, "nowhere", "deep")), false);
});

test("--approvals names one approvals file for the projects checked", async () => {
  const dir = await project(join(root, "approvals"));
  const policy = writePolicy(join(root, "approvals-policy.json"), { version: 1, releaseApprovals: { required: 1 } });
  writeFileSync(join(root, "release-approvals.json"), JSON.stringify({ version: 1, release: "0.1.0", approvals: [{ by: "alice" }] }));

  const result = await sdkloom(dir, "policy", "check", "--policy", policy, "--require-approvals", "--approvals", "../release-approvals.json");
  assert.equal(result.code, 0, result.out.join("\n"));

  writeFileSync(join(dir, "sdkloom.approvals.json"), "{ not json");
  const broken = await sdkloom(dir, "policy", "check", "--policy", policy, "--require-approvals", "--json");
  assert.equal(broken.code, 1);
  assert.match(report(broken).violations[0] ?? "", /^\. release\.approvals: sdkloom\.approvals\.json: cannot be read/);
  writeFileSync(join(dir, "sdkloom.approvals.json"), JSON.stringify({ version: 1, release: "0.1.0", approvals: [{ role: "security" }] }));
  assert.match(report(await sdkloom(dir, "policy", "check", "--policy", policy, "--require-approvals", "--json")).violations[0] ?? "", /each approval needs a "by" name/);
});

test("the audit report is deterministic, carries no machine paths and --out saves it for CI", async () => {
  const dir = await project(join(root, "audit"), { license: "GPL-3.0-only" });
  const policy = writePolicy(join(root, "audit-policy.json"));

  const first = await sdkloom(dir, "policy", "check", "--policy", policy, "--ci", "--json", "--out", "reports/policy.json");
  const second = await sdkloom(dir, "policy", "check", "--policy", policy, "--ci", "--json");

  assert.equal(first.code, 1);
  assert.deepEqual(first.out, second.out, "the same project and policy give the same bytes");
  assert.equal(readFileSync(join(dir, "reports", "policy.json"), "utf8"), `${first.out.join("\n")}\n`, "--out writes the same document");
  assert.equal(report(first).policy.sha256, createHash("sha256").update(readFileSync(policy, "utf8"), "utf8").digest("hex"));
  assert.ok(!first.out.join("\n").includes(root), "no absolute path in the report");
  assert.deepEqual(Object.keys(report(first)), ["schemaVersion", "policyVersion", "mode", "approvalsEnforced", "ok", "policy", "counts", "projects", "violations", "advisories"]);
  assert.deepEqual(first.err, []);
});

test("a missing, broken or misused policy is an error the user can act on, never a pass", async () => {
  const dir = await project(join(root, "errors"));

  const none = await sdkloom(dir, "policy", "check");
  assert.equal(none.code, 1);
  assert.deepEqual(none.err, ["no organization policy: pass --policy <file>, set SDKLOOM_POLICY, or add sdkloom.policy.json to the project or a parent directory"]);

  const missing = await sdkloom(dir, "policy", "check", "--policy", "nope.json");
  assert.deepEqual([missing.code, missing.err], [1, ["organization policy nope.json: file not found"]]);

  writePolicy(join(dir, "typo.json"), { version: 1, licences: { allow: ["MIT"] } });
  const typo = await sdkloom(dir, "policy", "check", "--policy", "typo.json");
  assert.equal(typo.code, 1);
  assert.match(typo.err[0] ?? "", /typo\.json is invalid: policy: unknown key "licences"; the policy defines no rules/);

  const usage = await sdkloom(dir, "policy");
  assert.equal(usage.code, 2);
  assert.equal(usage.err[0], "unknown command: policy");
});

test("the CLI help documents the policy command and its flags", async () => {
  const help = (await sdkloom(root, "help")).out.join("\n");
  assert.match(help, /policy check \[<dir>\.\.\.\] \[--policy <file>\] \[--ci\] \[--require-approvals\] \[--approvals <file>\] \[--json\] \[--out <file>\]/);
  assert.match(help, /\$SDKLOOM_POLICY/);
  assert.match(help, /A local run reports SBOMs and approvals as advisory; --ci enforces them/);
});
