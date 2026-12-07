// What the organization policy is judged against: the facts about one project, read from its config, its definition, the
// lock file, the SBOMs `sdkloom publish` wrote and the approvals file. Gathering is separate from judging
// (policy-rules.ts) so the rules can be tested without a project on disk.

import { existsSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { buildInMemory, checkBuild } from "./build.ts";
import { toPosix } from "./io.ts";
import { loadProject } from "./project.ts";
import type { ApprovalEntry, ApprovalFacts, ProjectFacts, SbomState } from "./policy-rules.ts";

/** Where a release's approvals are recorded, next to sdkloom.config.ts. */
export const APPROVALS_FILE = "sdkloom.approvals.json";
const LOCK_SHA_PROPERTY = "sdkloom:lock-output-sha256";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The approvals of a release: `{ "version": 1, "release": "0.1.0", "approvals": [{ "by": "alice", "role": "security" }] }`. */
export function readApprovals(path: string, display: string): ApprovalFacts {
  if (!existsSync(path)) return { found: false, approvals: [] };
  const unusable = (problem: string): ApprovalFacts => ({ found: true, approvals: [], problem: `${display}: ${problem}` });
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch (error: unknown) {
    return unusable(`cannot be read (${messageOf(error)})`);
  }
  if (!isRecord(value) || value["version"] !== 1) return unusable('must be an object with "version": 1');
  if (typeof value["release"] !== "string" || value["release"] === "") return unusable('"release" must name the SDK version approved');
  const list = value["approvals"];
  if (!Array.isArray(list)) return unusable('"approvals" must be a list');
  const approvals: ApprovalEntry[] = [];
  for (const entry of list) {
    if (!isRecord(entry) || typeof entry["by"] !== "string" || entry["by"] === "" || (entry["role"] !== undefined && typeof entry["role"] !== "string")) return unusable('each approval needs a "by" name and optionally a "role"');
    approvals.push({ by: entry["by"], ...(typeof entry["role"] === "string" ? { role: entry["role"] } : {}) });
  }
  return { found: true, release: value["release"], approvals };
}

/** Whether the SBOM `sdkloom publish` wrote for a target is there and names the target's current lock. */
function sbomState(path: string, lockSha256: string): SbomState {
  if (!existsSync(path)) return "missing";
  try {
    const bom: unknown = JSON.parse(readFileSync(path, "utf8"));
    const component = isRecord(bom) && isRecord(bom["metadata"]) ? bom["metadata"]["component"] : undefined;
    const properties = isRecord(component) && Array.isArray(component["properties"]) ? component["properties"] : [];
    return properties.some((property) => isRecord(property) && property["name"] === LOCK_SHA_PROPERTY && property["value"] === lockSha256) ? "ok" : "stale";
  } catch {
    return "stale";
  }
}

export interface GatherOptions {
  /** Where the check runs; project paths in the report are relative to it. */
  readonly cwd: string;
  /** The approvals file to use for every project instead of <project>/sdkloom.approvals.json. */
  readonly approvals?: string;
}

/** The facts about the project in `dir`; a project that cannot be loaded yields its error instead of throwing. */
export async function gatherFacts(dir: string, options: GatherOptions): Promise<ProjectFacts> {
  const root = resolve(options.cwd, dir);
  const path = toPosix(relative(options.cwd, root)) || ".";
  try {
    const project = await loadProject(root);
    const result = buildInMemory(project);
    const approvalsPath = options.approvals === undefined ? join(root, APPROVALS_FILE) : resolve(options.cwd, options.approvals);
    const { apiVersions } = project.definition;
    return {
      path,
      name: project.config.name,
      version: project.config.version,
      ...(project.config.publish?.license === undefined ? {} : { license: project.config.publish.license }),
      targets: result.targets.map((target) => ({ name: target.name, language: target.language, packageName: target.packageName, range: target.profile.range, tested: target.profile.test })),
      ...(apiVersions === undefined ? {} : { apiVersions: { header: apiVersions.header, values: apiVersions.values } }),
      lockIssues: checkBuild(root, result),
      sbom: result.targets.map((target) => ({ target: target.name, state: sbomState(join(root, "dist", target.name, "bom.cdx.json"), target.lockFile.output.sha256) })),
      approvals: readApprovals(approvalsPath, toPosix(relative(options.cwd, approvalsPath))),
    };
  } catch (error: unknown) {
    // The report must not depend on where the checkout lives: name the project by its relative path.
    return { path, targets: [], lockIssues: [], sbom: [], approvals: { found: false, approvals: [] }, loadError: messageOf(error).split(root).join(path) };
  }
}
