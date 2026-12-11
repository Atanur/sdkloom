// sdkloom release check [--json] — release blockers, readiness evidence, per-registry state and an honest provenance
// report for the current version, without building packages or touching a registry. Exits 1 on any blocker.
// sdkloom ci github [--provenance] [--out <file>] [--check] [--force] — writes the release workflow for GitHub Actions.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { buildInMemory, checkBuild, SDKLOOM_VERSION } from "../build.ts";
import { githubWorkflow, WORKFLOW_FILE } from "../ci-workflow.ts";
import { GATE_POLICY_FILE } from "../gate.ts";
import { gitHasRef } from "../git.ts";
import { containedPath, toPosix, type Io } from "../io.ts";
import { loadProject, releaseTags, type Project } from "../project.ts";
import { readState } from "../publish-state.ts";
import { formatReadiness, releaseReadiness, type ReadinessReport } from "../release-readiness.ts";
import { membershipOf } from "../workspace.ts";
import { messageOf } from "./build.ts";

function changelogOf(root: string, version: string): { present: boolean; mentionsVersion: boolean } {
  const path = join(root, "CHANGELOG.md");
  if (!existsSync(path)) return { present: false, mentionsVersion: false };
  return { present: true, mentionsVersion: readFileSync(path, "utf8").includes(version) };
}

/** The readiness of the project in `io.cwd`, from the files, the git tags, the publish ledger and the environment. */
export async function readinessOf(io: Io, env: Readonly<Record<string, string | undefined>> = process.env): Promise<ReadinessReport> {
  const project = await loadProject(io.cwd, io.config);
  const result = buildInMemory(project);
  const { version } = project.config;
  const gate = project.config.gate ?? (existsSync(join(io.cwd, GATE_POLICY_FILE)) ? GATE_POLICY_FILE : undefined);
  return releaseReadiness({
    version,
    publish: project.config.publish,
    targets: result.targets.map((target) => ({ name: target.name, language: target.language, packageName: target.packageName, outputSha256: target.lockFile.output.sha256 })),
    buildIssues: checkBuild(io.cwd, result),
    changelog: changelogOf(io.cwd, version),
    ...withTag(project, io.cwd),
    state: readState(join(containedPath(io.cwd, "dist", "dist directory"), "publish-state.json")),
    gatePolicy: gate !== undefined,
    env,
    ...(project.workspaceSdk === undefined ? {} : { workspaceSdk: project.workspaceSdk }),
  });
}

function withTag(project: Project, root: string): { existingTag?: string } {
  const tag = releaseTags(project.config.version, project.workspaceSdk).find((candidate) => gitHasRef(root, candidate));
  return tag === undefined ? {} : { existingTag: tag };
}

export async function releaseCommand(subcommand: string | undefined, io: Io, json: boolean): Promise<number> {
  if (subcommand !== "check") {
    io.err("usage: sdkloom release check [--json]");
    return 2;
  }
  try {
    const report = await readinessOf(io);
    if (json) io.out(JSON.stringify({ command: "release check", ok: report.ready, ...report }, null, 2));
    else formatReadiness(report).forEach((line) => io.out(line));
    return report.ready ? 0 : 1;
  } catch (error: unknown) {
    io.err(messageOf(error));
    return 1;
  }
}

export interface CiOptions {
  readonly provenance: boolean;
  readonly out?: string;
  readonly check: boolean;
  readonly force: boolean;
}

export async function ciCommand(subcommand: string | undefined, io: Io, options: CiOptions): Promise<number> {
  if (subcommand !== "github") {
    io.err("usage: sdkloom ci github [--provenance] [--out <file>] [--check] [--force]");
    return 2;
  }
  try {
    const project = await loadProject(io.cwd, io.config);
    const { targets } = buildInMemory(project);
    const membership = await membershipOf(io.cwd);
    const workspace = membership === undefined ? undefined : { sdk: membership.member.name, directory: toPosix(relative(membership.workspace.root, io.cwd)) };
    const text = githubWorkflow({
      languages: targets.map((target) => target.language),
      sdkloomVersion: SDKLOOM_VERSION,
      provenance: options.provenance,
      hasJava: targets.some((target) => target.language === "java"),
      ...(workspace === undefined ? {} : { workspace }),
    });
    // In a workspace the workflow lives at the repository root, next to the manifest.
    const base = membership === undefined ? io.cwd : membership.workspace.root;
    const file = options.out ?? WORKFLOW_FILE;
    const path = containedPath(base, file, "--out");
    const current = existsSync(path) ? readFileSync(path, "utf8") : undefined;
    if (options.check) {
      if (current === text) {
        io.out(`${file} is up to date`);
        return 0;
      }
      io.err(current === undefined ? `${file} is missing; run sdkloom ci github` : `${file} differs from what sdkloom ci github writes; run it with --force to replace it, or keep your edits`);
      return 1;
    }
    if (current !== undefined && current !== text && !options.force) {
      io.err(`${file} exists and differs; pass --force to replace it`);
      return 1;
    }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    io.out(`wrote ${file}${options.provenance ? " (attests dist/ artifacts with the job's OIDC identity)" : ""}`);
    io.out(`add these repository secrets: ${[...new Set(text.match(/secrets\.([A-Z_]+)/g)?.map((match) => match.slice("secrets.".length)) ?? [])].join(", ") || "none"}`);
    return 0;
  } catch (error: unknown) {
    io.err(messageOf(error));
    return 1;
  }
}
