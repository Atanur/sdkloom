// Release readiness: what stands between this project and a release on every registry it targets, the evidence that
// it is ready, and an honest account of provenance. Pure: the command gathers the facts (config, build check, publish
// ledger, environment, tags) and this module judges them, so every rule is testable without a network or a registry.

import type { PublishMetadata } from "@sdkloom/core";
import type { Language } from "./kits.ts";
import { nextCommand, type PublishState } from "./publish-state.ts";

export type CheckStatus = "pass" | "blocker" | "warning" | "info";

export interface ReadinessCheck {
  /** Stable id for scripts: "version.semver", "metadata.license", "publish.partial", … */
  readonly id: string;
  readonly status: CheckStatus;
  readonly message: string;
  /** What to do about it, when there is something to do. */
  readonly fix?: string;
}

/** What a registry offers for provenance and what this release actually has. */
export interface ProvenanceReport {
  readonly target: string;
  readonly registry: string;
  /** What the registry itself can verify: an attestation format, author signatures, a checksum log, or nothing. */
  readonly registrySupports: string;
  /** What this release will carry. "none" is reported as such, never implied. */
  readonly status: "attested" | "signed" | "checksum-log" | "none";
  readonly note: string;
}

export interface RegistryInfo {
  readonly registry: string;
  /** The token publish reads; empty for registries sdkloom does not upload to (Go). */
  readonly tokenVariable: string;
  readonly supports: string;
}

/** The registry each language publishes to, its token, and what it supports for provenance. */
export const REGISTRIES: Readonly<Record<Language, RegistryInfo>> = {
  typescript: { registry: "npm", tokenVariable: "NPM_TOKEN", supports: "Sigstore provenance statements from a supported CI identity" },
  python: { registry: "PyPI", tokenVariable: "PYPI_TOKEN", supports: "PEP 740 attestations through trusted publishing" },
  java: { registry: "Maven Central", tokenVariable: "MAVEN_CENTRAL_TOKEN", supports: "required PGP signatures; no provenance attestations" },
  go: { registry: "Go module proxy", tokenVariable: "", supports: "the public checksum database (sum.golang.org); no attestations" },
  rust: { registry: "crates.io", tokenVariable: "CARGO_REGISTRY_TOKEN", supports: "no provenance attestations" },
  csharp: { registry: "NuGet", tokenVariable: "NUGET_API_KEY", supports: "author signatures with a code-signing certificate; no provenance attestations" },
};

export interface ReadinessTarget {
  readonly name: string;
  readonly language: Language;
  readonly packageName: string;
  /** sha256 of the target's locked output: the evidence that ties a package to its build. */
  readonly outputSha256: string;
}

export interface ReadinessFacts {
  readonly version: string;
  readonly publish: PublishMetadata | undefined;
  readonly targets: readonly ReadinessTarget[];
  /** Differences between a fresh build and the files on disk (empty: up to date). */
  readonly buildIssues: readonly string[];
  readonly changelog: { readonly present: boolean; readonly mentionsVersion: boolean };
  /** The release tag that exists already, if any. */
  readonly existingTag?: string;
  readonly state: PublishState;
  readonly gatePolicy: boolean;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly workspaceSdk?: string;
}

export interface ReadinessReport {
  readonly version: string;
  readonly ready: boolean;
  readonly blockers: number;
  readonly warnings: number;
  readonly checks: readonly ReadinessCheck[];
  readonly evidence: readonly string[];
  readonly provenance: readonly ProvenanceReport[];
  /** Per target, what the publish ledger says about this version. */
  readonly registries: readonly { readonly target: string; readonly registry: string; readonly status: "published" | "failed" | "pending" | "manual"; readonly detail?: string }[];
}

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/** A CI job that can request an OpenID Connect token, which provenance and trusted publishing need. */
export function ciIdentity(env: Readonly<Record<string, string | undefined>>): string | undefined {
  if (env["GITHUB_ACTIONS"] === "true" && (env["ACTIONS_ID_TOKEN_REQUEST_URL"] ?? "") !== "") return "GitHub Actions (OIDC)";
  if (env["GITLAB_CI"] === "true" && Object.keys(env).some((key) => key.endsWith("_ID_TOKEN") || key === "SIGSTORE_ID_TOKEN")) return "GitLab CI (id_tokens)";
  return undefined;
}

function versionChecks(facts: ReadinessFacts): ReadinessCheck[] {
  const tag = facts.workspaceSdk === undefined ? `v${facts.version}` : `${facts.workspaceSdk}/v${facts.version}`;
  return [
    SEMVER.test(facts.version)
      ? { id: "version.semver", status: "pass", message: `version ${facts.version} is a semantic version` }
      : { id: "version.semver", status: "blocker", message: `version ${facts.version} is not a semantic version (MAJOR.MINOR.PATCH)`, fix: "sdkloom version --bump patch|minor|major" },
    !facts.changelog.present
      ? { id: "changelog", status: "warning", message: "no CHANGELOG.md", fix: "sdkloom version writes it" }
      : facts.changelog.mentionsVersion
        ? { id: "changelog", status: "pass", message: `CHANGELOG.md has ${facts.version}` }
        : { id: "changelog", status: "warning", message: `CHANGELOG.md does not mention ${facts.version}`, fix: "sdkloom version" },
    facts.existingTag === undefined
      ? { id: "version.tag", status: "pass", message: `${tag} is not tagged yet` }
      : { id: "version.tag", status: "info", message: `${facts.existingTag} is tagged already: this version was (at least partly) released; finish it, or set the next version with sdkloom version` },
  ];
}

function metadataChecks(facts: ReadinessFacts): ReadinessCheck[] {
  const maven = facts.targets.some((target) => target.language === "java");
  const fields: readonly (keyof PublishMetadata)[] = ["license", "repository", "homepage", "authors"];
  return fields.map((field): ReadinessCheck => {
    const value = facts.publish?.[field];
    const present = Array.isArray(value) ? value.length > 0 : typeof value === "string" && value.trim() !== "";
    if (present) return { id: `metadata.${field}`, status: "pass", message: `publish.${field} is set` };
    const required = maven || field === "license";
    return {
      id: `metadata.${field}`,
      status: required ? "blocker" : "warning",
      message: `publish.${field} is missing${maven ? " (Maven Central requires it)" : ""}`,
      fix: `add publish.${field} to sdkloom.config.ts`,
    };
  });
}

function registryStatus(facts: ReadinessFacts): ReadinessReport["registries"] {
  const release = facts.state.releases[facts.version] ?? {};
  return facts.targets.map((target) => {
    const { registry, tokenVariable } = REGISTRIES[target.language];
    if (tokenVariable === "") return { target: target.name, registry, status: "manual", detail: "published by pushing the release tag" };
    const entry = release[target.name];
    if (entry === undefined) return { target: target.name, registry, status: "pending" };
    return { target: target.name, registry, status: entry.status, ...(entry.status === "failed" && entry.error !== undefined ? { detail: entry.error } : entry.result === undefined ? {} : { detail: entry.result }) };
  });
}

/** A release some registries accepted and others did not: the one state that must be finished, not restarted. */
export function partialFailure(registries: ReadinessReport["registries"], workspaceSdk?: string): ReadinessCheck | undefined {
  const uploaded = registries.filter((entry) => entry.status !== "manual");
  const published = uploaded.filter((entry) => entry.status === "published");
  const unfinished = uploaded.filter((entry) => entry.status !== "published");
  if (published.length === 0 || unfinished.length === 0) return undefined;
  return {
    id: "publish.partial",
    status: "blocker",
    message: `release half done: ${published.map((entry) => entry.target).join(", ")} published; ${unfinished.map((entry) => `${entry.target} ${entry.status}${entry.detail === undefined ? "" : ` (${entry.detail})`}`).join(", ")}. Published versions are immutable; do not bump the version to retry`,
    fix: nextCommand(unfinished.map((entry) => entry.target), workspaceSdk),
  };
}

function credentialChecks(facts: ReadinessFacts): ReadinessCheck[] {
  const needed = [...new Set(facts.targets.map((target) => REGISTRIES[target.language].tokenVariable).filter((name) => name !== ""))];
  const tokens = needed.map((name): ReadinessCheck =>
    (facts.env[name] ?? "") !== ""
      ? { id: `credentials.${name}`, status: "pass", message: `${name} is set` }
      : { id: `credentials.${name}`, status: "warning", message: `${name} is not set here; publish needs it where it runs (CI secrets)`, fix: `set ${name} in the release job's secrets` },
  );
  const signing = facts.targets.some((target) => target.language === "java")
    ? [(facts.env["SDKLOOM_GPG_KEY"] ?? "") !== "" ? { id: "credentials.SDKLOOM_GPG_KEY", status: "pass" as const, message: "SDKLOOM_GPG_KEY is set: Maven artifacts are signed" } : { id: "credentials.SDKLOOM_GPG_KEY", status: "warning" as const, message: "SDKLOOM_GPG_KEY is not set here; Maven Central refuses unsigned artifacts", fix: "set SDKLOOM_GPG_KEY to the gpg key id in the release job" }]
    : [];
  return [...tokens, ...signing];
}

function provenanceOf(facts: ReadinessFacts): ProvenanceReport[] {
  const identity = ciIdentity(facts.env);
  return facts.targets.map((target): ProvenanceReport => {
    const { registry, supports } = REGISTRIES[target.language];
    const base = { target: target.name, registry, registrySupports: supports };
    if (target.language === "java" && (facts.env["SDKLOOM_GPG_KEY"] ?? "") !== "") return { ...base, status: "signed", note: "PGP-signed with SDKLOOM_GPG_KEY; Maven Central has no provenance attestations" };
    if (target.language === "go") return { ...base, status: "checksum-log", note: "the module's hash is recorded in sum.golang.org when first fetched; there is no attestation" };
    if (identity !== undefined && facts.env["SDKLOOM_ATTEST"] === "1") {
      return { ...base, status: "attested", note: `dist/ artifacts are attested by the CI workflow (${identity}); sdkloom's own upload does not attach a registry provenance statement` };
    }
    return {
      ...base,
      status: "none",
      note: identity === undefined
        ? "no CI identity here: run the release from a CI job with OIDC (sdkloom ci github --provenance) to attest the artifacts"
        : "CI identity found but the workflow does not attest; regenerate it with sdkloom ci github --provenance",
    };
  });
}

/** Judges the facts: every check, the evidence, provenance and the per-registry state of this version. */
export function releaseReadiness(facts: ReadinessFacts): ReadinessReport {
  const registries = registryStatus(facts);
  const partial = partialFailure(registries, facts.workspaceSdk);
  const checks: ReadinessCheck[] = [
    ...versionChecks(facts),
    ...metadataChecks(facts),
    facts.buildIssues.length === 0
      ? { id: "build.reproducible", status: "pass", message: "the generated files match a fresh build" }
      : { id: "build.reproducible", status: "blocker", message: `the generated files differ from a fresh build: ${facts.buildIssues.slice(0, 3).join("; ")}${facts.buildIssues.length > 3 ? ` (+${facts.buildIssues.length - 3} more)` : ""}`, fix: "sdkloom build" },
    facts.gatePolicy
      ? { id: "gate.policy", status: "pass", message: "a release-gate policy holds the tests to zero skips (sdkloom verify runs it)" }
      : { id: "gate.policy", status: "warning", message: "no release-gate policy: skipped runtimes or tests do not fail verify", fix: "add sdkloom.gate.json" },
    ...credentialChecks(facts),
    ...(partial === undefined ? [] : [partial]),
  ];
  const evidence = [
    ...facts.targets.map((target) => `${target.name}: ${target.packageName}@${facts.version}, locked output sha256 ${target.outputSha256}`),
    "publish writes a CycloneDX SBOM (bom.cdx.json) next to every package in dist/",
    ...registries.filter((entry) => entry.status === "published").map((entry) => `${entry.target}: published to ${entry.registry}${entry.detail === undefined ? "" : ` (${entry.detail})`}`),
  ];
  const blockers = checks.filter((check) => check.status === "blocker").length;
  const warnings = checks.filter((check) => check.status === "warning").length;
  return { version: facts.version, ready: blockers === 0, blockers, warnings, checks, evidence, provenance: provenanceOf(facts), registries };
}

const SYMBOL: Readonly<Record<CheckStatus, string>> = { pass: "✓", blocker: "✗", warning: "!", info: "ℹ" };

/** The report as lines for a terminal: blockers and warnings with their fixes, then evidence and provenance. */
export function formatReadiness(report: ReadinessReport): string[] {
  return [
    ...report.checks.map((check) => `${SYMBOL[check.status]} ${check.message}${check.fix === undefined || check.status === "pass" ? "" : ` → ${check.fix}`}`),
    "",
    "registries:",
    ...report.registries.map((entry) => `  ${entry.target} → ${entry.registry}: ${entry.status}${entry.detail === undefined ? "" : ` (${entry.detail})`}`),
    "provenance:",
    ...report.provenance.map((entry) => `  ${entry.target} → ${entry.registry}: ${entry.status}; ${entry.note}`),
    "evidence:",
    ...report.evidence.map((line) => `  ${line}`),
    "",
    report.ready ? `ready to release ${report.version} (${report.warnings} warning${report.warnings === 1 ? "" : "s"})` : `not ready: ${report.blockers} blocker${report.blockers === 1 ? "" : "s"}`,
  ];
}
