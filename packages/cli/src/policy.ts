// The organization policy: rules an organization defines once (sdkloom.policy.json) and applies to every SDK project and
// workspace, next to the release gate (gate.ts), which holds one project's test run to its own matrix. The policy covers
// what the gate cannot: approved licenses, package naming, supported runtime baselines, API versioning, the provenance
// of the generated code and release approvals. This file is the policy's schema, its loader and where it is found; the
// evaluator is policy-rules.ts and the machine-readable report is policy-report.ts.

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export const POLICY_FILE = "sdkloom.policy.json";
/** Names a policy file for every command of a shell or CI job: one place for an organization to publish its rules. */
export const POLICY_ENV = "SDKLOOM_POLICY";
export const POLICY_VERSION = 1;

export interface LicensePolicy {
  /** SPDX ids a package may carry. An expression ("MIT OR Apache-2.0") passes when one alternative is entirely allowed. */
  readonly allow: readonly string[];
  /** SPDX ids that always fail, even inside an allowed expression. */
  readonly deny?: readonly string[];
  /** A project with no `publish.license` fails. Default true. */
  readonly required?: boolean;
}

export interface NamingPolicy {
  /** A regular expression the project name (`name` in sdkloom.config.ts) must match. */
  readonly project?: string;
  /** Regular expressions for package names, by target ("python-py27"), language ("python") or "*" for any target. */
  readonly packages?: Readonly<Record<string, string>>;
}

export interface RuntimeBaseline {
  /** The oldest runtime version the SDK must support and test on, e.g. "18" for Node.js or "3.8" for Python. */
  readonly minimum: string;
}

export interface ApiVersioningPolicy {
  /** The SDK must declare `apiVersions`, so clients can pin an API version. */
  readonly required?: boolean;
  /** The header that carries the API version. */
  readonly header?: string;
  /** A regular expression every declared API version must match, e.g. "^\\d{4}-\\d{2}-\\d{2}$" for dated versions. */
  readonly pattern?: string;
  /** The SDK's own `version` must be a semantic version (MAJOR.MINOR.PATCH). */
  readonly semver?: boolean;
}

export interface ProvenancePolicy {
  /** The generated code matches sdkloom.lock.json, which records the kit, the definition and every file's hash. Default true. */
  readonly lock?: boolean;
  /** Every package has a CycloneDX SBOM (dist/<target>/bom.cdx.json) that names this lock. Advisory until `--ci`. */
  readonly sbom?: boolean;
}

export interface ApprovalPolicy {
  /** How many distinct people must approve the release. */
  readonly required: number;
  /** Roles that must each have approved ("security", "platform"). */
  readonly roles?: readonly string[];
}

export interface OrgPolicy {
  readonly version: typeof POLICY_VERSION;
  /** What reports call the policy. */
  readonly name?: string;
  readonly licenses?: LicensePolicy;
  readonly naming?: NamingPolicy;
  readonly runtimeBaselines?: Readonly<Record<string, RuntimeBaseline>>;
  readonly apiVersioning?: ApiVersioningPolicy;
  readonly provenance?: ProvenancePolicy;
  readonly releaseApprovals?: ApprovalPolicy;
}

export interface LoadedPolicy {
  readonly policy: OrgPolicy;
  /** The SHA-256 of the file, so a report says exactly which rules it applied. */
  readonly sha256: string;
}

const POLICY_KEYS = ["version", "name", "licenses", "naming", "runtimeBaselines", "apiVersioning", "provenance", "releaseApprovals"];
const RULE_KEYS = POLICY_KEYS.filter((key) => key !== "version" && key !== "name");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unknownKeys(value: Record<string, unknown>, known: readonly string[], where: string): string[] {
  return Object.keys(value).filter((key) => !known.includes(key)).map((key) => `${where}: unknown key "${key}"`);
}

function stringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string" && item !== "");
}

/** A regular expression from a policy, or the reason it cannot be one. */
export function patternOf(source: string): RegExp | string {
  try {
    return new RegExp(source);
  } catch (error: unknown) {
    return error instanceof Error ? error.message : String(error);
  }
}

function checkPattern(value: unknown, where: string, issues: string[]): void {
  if (typeof value !== "string" || value === "") issues.push(`${where} must be a regular expression string`);
  else {
    const compiled = patternOf(value);
    if (typeof compiled === "string") issues.push(`${where} is not a valid regular expression (${compiled})`);
  }
}

function checkBoolean(section: Record<string, unknown>, key: string, where: string, issues: string[]): void {
  if (section[key] !== undefined && typeof section[key] !== "boolean") issues.push(`${where}.${key} must be true or false`);
}

function checkLicenses(value: unknown, issues: string[]): void {
  if (!isRecord(value)) return void issues.push('"licenses" must be an object');
  issues.push(...unknownKeys(value, ["allow", "deny", "required"], "licenses"));
  if (!stringList(value["allow"]) || value["allow"].length === 0) issues.push("licenses.allow must be a non-empty list of SPDX ids");
  if (value["deny"] !== undefined && !stringList(value["deny"])) issues.push("licenses.deny must be a list of SPDX ids");
  checkBoolean(value, "required", "licenses", issues);
}

function checkNaming(value: unknown, issues: string[]): void {
  if (!isRecord(value)) return void issues.push('"naming" must be an object');
  issues.push(...unknownKeys(value, ["project", "packages"], "naming"));
  if (value["project"] !== undefined) checkPattern(value["project"], "naming.project", issues);
  const packages = value["packages"];
  if (packages === undefined) return;
  if (!isRecord(packages)) issues.push("naming.packages must be an object of target, language or * → regular expression");
  else Object.entries(packages).forEach(([key, pattern]) => checkPattern(pattern, `naming.packages.${key}`, issues));
}

const VERSION_PATTERN = /^\d+(\.\d+)*$/;

function checkBaselines(value: unknown, issues: string[]): void {
  if (!isRecord(value)) return void issues.push('"runtimeBaselines" must be an object of target or language → { "minimum": version }');
  for (const [key, baseline] of Object.entries(value)) {
    if (!isRecord(baseline)) issues.push(`runtimeBaselines.${key} must be an object`);
    else {
      issues.push(...unknownKeys(baseline, ["minimum"], `runtimeBaselines.${key}`));
      if (typeof baseline["minimum"] !== "string" || !VERSION_PATTERN.test(baseline["minimum"])) issues.push(`runtimeBaselines.${key}.minimum must be a version such as "18" or "3.8"`);
    }
  }
}

function checkApiVersioning(value: unknown, issues: string[]): void {
  if (!isRecord(value)) return void issues.push('"apiVersioning" must be an object');
  issues.push(...unknownKeys(value, ["required", "header", "pattern", "semver"], "apiVersioning"));
  checkBoolean(value, "required", "apiVersioning", issues);
  checkBoolean(value, "semver", "apiVersioning", issues);
  if (value["header"] !== undefined && (typeof value["header"] !== "string" || value["header"] === "")) issues.push("apiVersioning.header must be a header name");
  if (value["pattern"] !== undefined) checkPattern(value["pattern"], "apiVersioning.pattern", issues);
}

function checkProvenance(value: unknown, issues: string[]): void {
  if (!isRecord(value)) return void issues.push('"provenance" must be an object');
  issues.push(...unknownKeys(value, ["lock", "sbom"], "provenance"));
  checkBoolean(value, "lock", "provenance", issues);
  checkBoolean(value, "sbom", "provenance", issues);
}

function checkApprovals(value: unknown, issues: string[]): void {
  if (!isRecord(value)) return void issues.push('"releaseApprovals" must be an object');
  issues.push(...unknownKeys(value, ["required", "roles"], "releaseApprovals"));
  const required = value["required"];
  if (typeof required !== "number" || !Number.isInteger(required) || required < 1) issues.push("releaseApprovals.required must be a whole number of at least 1");
  if (value["roles"] !== undefined && !stringList(value["roles"])) issues.push("releaseApprovals.roles must be a list of role names");
}

/** Validates a parsed policy; an unknown version or key is an error, so a typo cannot loosen the policy. */
export function checkOrgPolicy(value: unknown): { readonly policy: OrgPolicy } | { readonly issues: readonly string[] } {
  if (!isRecord(value)) return { issues: ["the policy must be a JSON object"] };
  const issues = unknownKeys(value, POLICY_KEYS, "policy");
  if (value["version"] !== POLICY_VERSION) issues.push(`"version" must be ${POLICY_VERSION}, not ${JSON.stringify(value["version"])}`);
  if (value["name"] !== undefined && (typeof value["name"] !== "string" || value["name"] === "")) issues.push('"name" must be a non-empty string');
  if (!RULE_KEYS.some((key) => value[key] !== undefined)) issues.push(`the policy defines no rules; add one of ${RULE_KEYS.join(", ")}`);

  if (value["licenses"] !== undefined) checkLicenses(value["licenses"], issues);
  if (value["naming"] !== undefined) checkNaming(value["naming"], issues);
  if (value["runtimeBaselines"] !== undefined) checkBaselines(value["runtimeBaselines"], issues);
  if (value["apiVersioning"] !== undefined) checkApiVersioning(value["apiVersioning"], issues);
  if (value["provenance"] !== undefined) checkProvenance(value["provenance"], issues);
  if (value["releaseApprovals"] !== undefined) checkApprovals(value["releaseApprovals"], issues);
  return issues.length > 0 ? { issues } : { policy: value as unknown as OrgPolicy };
}

/** Reads and validates a policy file; a missing, unreadable or invalid file is an error, never an empty policy. */
export function loadOrgPolicy(path: string, display: string = path): LoadedPolicy {
  let text: string;
  let value: unknown;
  try {
    text = readFileSync(path, "utf8");
    value = JSON.parse(text);
  } catch (error: unknown) {
    const reason = error instanceof Error && "code" in error && error.code === "ENOENT" ? "file not found" : `cannot be read (${error instanceof Error ? error.message : String(error)})`;
    throw new Error(`organization policy ${display}: ${reason}`);
  }
  const checked = checkOrgPolicy(value);
  if ("issues" in checked) throw new Error(`organization policy ${display} is invalid: ${checked.issues.join("; ")}`);
  return { policy: checked.policy, sha256: createHash("sha256").update(text, "utf8").digest("hex") };
}

/**
 * Where the policy for these projects comes from, most specific first: `--policy <file>`, then $SDKLOOM_POLICY (an
 * organization sets it once for every job), then the nearest sdkloom.policy.json in the first project's directory or one
 * of its parents (a workspace or monorepo root holds one policy for all its projects). undefined when there is none.
 */
export function findPolicyFile(cwd: string, projectDir: string, explicit: string | undefined, env: Readonly<Record<string, string | undefined>> = process.env): string | undefined {
  if (explicit !== undefined) return resolve(cwd, explicit);
  const fromEnv = env[POLICY_ENV];
  if (fromEnv !== undefined && fromEnv !== "") return resolve(cwd, fromEnv);
  let dir = resolve(cwd, projectDir);
  for (;;) {
    const candidate = join(dir, POLICY_FILE);
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}
