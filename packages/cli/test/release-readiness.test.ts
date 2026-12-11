// Release readiness rules, judged from facts alone: blockers, evidence, cross-registry partial failures and provenance.

import { test } from "node:test";
import assert from "node:assert/strict";
import { githubWorkflow } from "../src/ci-workflow.ts";
import { EMPTY_STATE, withEntry } from "../src/publish-state.ts";
import { ciIdentity, formatReadiness, partialFailure, releaseReadiness, type ReadinessFacts } from "../src/release-readiness.ts";

const METADATA = { license: "Apache-2.0", repository: "https://github.com/acme/pets", homepage: "https://acme.dev", authors: ["Acme"] };

const facts = (extra: Partial<ReadinessFacts> = {}): ReadinessFacts => ({
  version: "1.2.0",
  publish: METADATA,
  targets: [
    { name: "typescript", language: "typescript", packageName: "@acme/pets", outputSha256: "aa" },
    { name: "python", language: "python", packageName: "acme-pets", outputSha256: "bb" },
    { name: "go", language: "go", packageName: "example.com/pets", outputSha256: "cc" },
  ],
  buildIssues: [],
  changelog: { present: true, mentionsVersion: true },
  state: EMPTY_STATE,
  gatePolicy: true,
  env: { NPM_TOKEN: "x", PYPI_TOKEN: "y" },
  ...extra,
});

const entry = (status: "published" | "failed", extra: Record<string, string> = {}) => ({ status, registry: "https://r", sha256: "s", at: "2026-01-01T00:00:00Z", ...extra });

test("a complete project is ready, with evidence per target", () => {
  const report = releaseReadiness(facts());
  assert.equal(report.ready, true);
  assert.equal(report.blockers, 0);
  assert.ok(report.evidence.some((line) => line === "typescript: @acme/pets@1.2.0, locked output sha256 aa"));
  assert.deepEqual(report.registries.map((item) => item.status), ["pending", "pending", "manual"]);
  assert.match(formatReadiness(report).at(-1) ?? "", /^ready to release 1\.2\.0/);
});

test("blockers name their fix: a bad version, missing license, a stale build", () => {
  const report = releaseReadiness(facts({ version: "1.2", publish: { repository: "r" }, buildIssues: ["generated/go is out of date; run sdkloom build"] }));
  assert.equal(report.ready, false);
  const blockers = report.checks.filter((check) => check.status === "blocker").map((check) => check.id);
  assert.deepEqual(blockers, ["version.semver", "metadata.license", "build.reproducible"]);
  assert.equal(report.checks.find((check) => check.id === "metadata.homepage")?.status, "warning");
  assert.equal(report.checks.find((check) => check.id === "build.reproducible")?.fix, "sdkloom build");
  assert.match(formatReadiness(report).at(-1) ?? "", /^not ready: 3 blockers$/);
});

test("Maven Central makes every metadata field and a signing key required", () => {
  const report = releaseReadiness(facts({ publish: { license: "MIT" }, targets: [{ name: "java", language: "java", packageName: "com.acme:pets", outputSha256: "dd" }], env: { MAVEN_CENTRAL_TOKEN: "t" } }));
  assert.deepEqual(report.checks.filter((check) => check.status === "blocker").map((check) => check.id), ["metadata.repository", "metadata.homepage", "metadata.authors"]);
  assert.equal(report.checks.find((check) => check.id === "credentials.SDKLOOM_GPG_KEY")?.status, "warning");
  assert.equal(report.provenance[0]?.status, "none");
  const signed = releaseReadiness(facts({ targets: [{ name: "java", language: "java", packageName: "com.acme:pets", outputSha256: "dd" }], env: { SDKLOOM_GPG_KEY: "ABC" } }));
  assert.equal(signed.provenance[0]?.status, "signed");
});

test("a release accepted by some registries and refused by others is a blocker whose fix finishes it", () => {
  let state = withEntry(EMPTY_STATE, "1.2.0", "typescript", entry("published", { result: "https://npm/acme" }));
  state = withEntry(state, "1.2.0", "python", entry("failed", { error: "403 Forbidden" }));
  const report = releaseReadiness(facts({ state, existingTag: "v1.2.0" }));
  const partial = report.checks.find((check) => check.id === "publish.partial");
  assert.equal(partial?.status, "blocker");
  assert.match(partial?.message ?? "", /typescript published; python failed \(403 Forbidden\)/);
  assert.match(partial?.message ?? "", /do not bump the version/);
  assert.equal(partial?.fix, "sdkloom publish --yes --target python");
  assert.equal(report.checks.find((check) => check.id === "version.tag")?.status, "info");
  assert.ok(report.evidence.includes("typescript: published to npm (https://npm/acme)"));
});

test("partial failure: pending targets count, manual (Go) ones do not, a workspace names its SDK", () => {
  const registries = [
    { target: "typescript", registry: "npm", status: "published" as const },
    { target: "rust", registry: "crates.io", status: "pending" as const },
    { target: "go", registry: "Go module proxy", status: "manual" as const },
  ];
  assert.equal(partialFailure(registries, "pets")?.fix, "sdkloom publish --yes --sdk pets --target rust");
  assert.equal(partialFailure(registries.filter((item) => item.target !== "rust")), undefined, "all uploads done");
  assert.equal(partialFailure(registries.filter((item) => item.target !== "typescript")), undefined, "nothing uploaded yet: not partial");
});

test("provenance is reported honestly: none without a CI identity, attested only when the workflow attests", () => {
  const local = releaseReadiness(facts());
  assert.deepEqual(local.provenance.map((item) => item.status), ["none", "none", "checksum-log"]);
  assert.match(local.provenance[0]?.note ?? "", /no CI identity/);
  const ci = { GITHUB_ACTIONS: "true", ACTIONS_ID_TOKEN_REQUEST_URL: "https://token" };
  assert.equal(ciIdentity(ci), "GitHub Actions (OIDC)");
  assert.equal(ciIdentity({ GITHUB_ACTIONS: "true" }), undefined, "no id-token permission");
  assert.equal(ciIdentity({ GITLAB_CI: "true", SIGSTORE_ID_TOKEN: "t" }), "GitLab CI (id_tokens)");
  assert.match(releaseReadiness(facts({ env: ci })).provenance[0]?.note ?? "", /does not attest/);
  assert.equal(releaseReadiness(facts({ env: { ...ci, SDKLOOM_ATTEST: "1" } })).provenance[0]?.status, "attested");
});

test("missing tokens and changelog warn but do not block", () => {
  const report = releaseReadiness(facts({ env: {}, changelog: { present: true, mentionsVersion: false }, gatePolicy: false }));
  assert.equal(report.ready, true);
  assert.deepEqual(report.checks.filter((check) => check.status === "warning").map((check) => check.id).sort(), ["changelog", "credentials.NPM_TOKEN", "credentials.PYPI_TOKEN", "gate.policy"]);
  assert.equal(releaseReadiness(facts({ changelog: { present: false, mentionsVersion: false } })).checks.find((check) => check.id === "changelog")?.status, "warning");
});

test("the GitHub workflow runs verify, readiness and publish with secrets by name, and attests only on request", () => {
  const plain = githubWorkflow({ languages: ["typescript", "python", "java", "go"], sdkloomVersion: "0.3.1", provenance: false, hasJava: true });
  assert.match(plain, /tags: \["v\*"\]/);
  assert.match(plain, /run: npx --yes sdkloom@0\.3\.1 verify\n/);
  assert.match(plain, /run: npx --yes sdkloom@0\.3\.1 release check\n/);
  assert.match(plain, /NPM_TOKEN: \$\{\{ secrets\.NPM_TOKEN \}\}/);
  assert.match(plain, /SDKLOOM_GPG_KEY: \$\{\{ secrets\.SDKLOOM_GPG_KEY \}\}/);
  assert.match(plain, /actions\/setup-java@v4/);
  assert.doesNotMatch(plain, /id-token: write|attest-build-provenance/);
  const attested = githubWorkflow({ languages: ["rust"], sdkloomVersion: "0.3.1", provenance: true, hasJava: false, workspace: { sdk: "pets", directory: "sdks/pets" } });
  assert.match(attested, /id-token: write\n {2}attestations: write/);
  assert.match(attested, /actions\/attest-build-provenance@v2/);
  assert.match(attested, /SDKLOOM_ATTEST: "1"/);
  assert.match(attested, /tags: \["pets\/v\*"\]/);
  assert.match(attested, /publish --yes --sdk pets/);
  assert.equal(attested, githubWorkflow({ languages: ["rust", "rust"], sdkloomVersion: "0.3.1", provenance: true, hasJava: false, workspace: { sdk: "pets", directory: "sdks/pets" } }));
});
