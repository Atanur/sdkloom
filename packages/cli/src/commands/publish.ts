// sdkloom publish [--dry-run] [--yes] [--target <language>] — packages every target (npm tarball, Python wheel, Maven
// Central bundle, ...) with an SBOM into dist/, then uploads them. Uploading needs --yes, complete metadata, a token per
// registry and, for Maven Central, gpg signatures (SDKLOOM_GPG_KEY). Every check runs, for every target that still has
// to be uploaded, before the first upload. What each registry accepted is recorded in dist/publish-state.json, so a
// release that failed half-way is finished with --target (or just by running it again) without re-uploading a version.

import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { cycloneDx, type PackageMetadata } from "@sdkloom/packager";
import { type TargetBuild } from "../kits.ts";
import type { Packaged } from "../languages/types.ts";
import { nextCommand, publishedEntry, readState, withEntry, writeState, type PublishState } from "../publish-state.ts";
import { buildInMemory, SDKLOOM_VERSION, writeBuild } from "../build.ts";
import { plural, containedPath, type Io } from "../io.ts";
import { languageModule } from "../languages/index.ts";
import { loadProject } from "../project.ts";
import { messageOf, reportBuilt } from "./build.ts";

const DIST = "dist";

/** 12345 → "12.1 kB": what a user downloads. */
export function kilobytes(size: number): string {
  return `${(size / 1024).toFixed(1)} kB`;
}

const STATE_FILE = "publish-state.json";

export interface PublishOptions {
  readonly dryRun: boolean;
  readonly yes: boolean;
  /** --target values: a target name ("python-py27") or a language ("python", with its variants); none means every target. */
  readonly targets: readonly string[];
}

/** The targets `wanted` names, in build order; a name that matches no target is an error that lists the ones there are. */
export function selectTargets(targets: readonly TargetBuild[], wanted: readonly string[]): readonly TargetBuild[] {
  if (wanted.length === 0) return targets;
  const unknown = wanted.filter((name) => !targets.some((target) => target.name === name || target.language === name));
  if (unknown.length > 0) throw new Error(`--target ${unknown.join(", ")} is not a target of this project; it has: ${targets.map((target) => target.name).join(", ")}`);
  return targets.filter((target) => wanted.some((name) => target.name === name || target.language === name));
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Writes the package and its SBOM into dist/<target>/. */
function writePackage(root: string, item: Packaged, version: string, metadata: PackageMetadata, io: Io): void {
  const dist = containedPath(root, DIST, "dist directory");
  const dir = containedPath(dist, item.target.name, `${item.target.name} package directory`);
  if (item.artifact.fileName !== basename(item.artifact.fileName) || item.artifact.fileName === "." || item.artifact.fileName === "..") throw new Error(`package file name escapes its directory: ${item.artifact.fileName}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, item.artifact.fileName), item.artifact.bytes);
  const kit = item.target.lockFile.kits[0];
  writeFileSync(
    join(dir, "bom.cdx.json"),
    cycloneDx({
      name: item.name,
      version,
      purl: item.purl,
      ...(metadata.license === undefined ? {} : { license: metadata.license }),
      kit: { name: kit?.name ?? item.target.language, version: kit?.version ?? "" },
      lockSha256: item.target.lockFile.output.sha256,
      sdkloomVersion: SDKLOOM_VERSION,
    }),
  );
  io.out(`${DIST}/${item.target.name}/${item.artifact.fileName} (${plural(item.artifact.contents.length, "file")}, ${kilobytes(item.artifact.bytes.length)}) → ${item.upload.registry}`);
  if (item.artifact.missing.length > 0) io.out(`  missing for ${item.upload.registry}: ${item.artifact.missing.join(", ")}`);
}

/** Everything that would make an upload fail for lack of metadata, signatures or a token. */
function preflightProblems(pending: readonly Packaged[]): string[] {
  return pending.flatMap((item) => [
    ...item.artifact.missing.map((field) => `${item.target.name}: ${field === "signatures" ? "unsigned; set SDKLOOM_GPG_KEY to sign with gpg" : `add publish.${field} to sdkloom.config.ts`}`),
    ...(process.env[item.upload.tokenVariable] === undefined ? [`${item.target.name}: set ${item.upload.tokenVariable}`] : []),
  ]);
}

interface UploadOutcome {
  readonly state: PublishState;
  readonly failed: readonly string[];
}

/** Uploads one target at a time and records every attempt right away; a failed target does not stop the others. */
async function uploadAll(pending: readonly Packaged[], version: string, statePath: string, initial: PublishState, io: Io): Promise<UploadOutcome> {
  let state = initial;
  const failed: string[] = [];
  for (const item of pending) {
    const name = item.target.name;
    const attempt = { registry: item.upload.registry, sha256: sha256(item.artifact.bytes), at: new Date().toISOString() };
    try {
      const result = await item.upload.send(process.env[item.upload.tokenVariable] ?? "");
      state = withEntry(state, version, name, { ...attempt, status: "published", result });
      io.out(`published ${item.name}@${version}: ${result}`);
    } catch (error: unknown) {
      state = withEntry(state, version, name, { ...attempt, status: "failed", error: messageOf(error) });
      io.err(`${name}: ${messageOf(error)}`);
      failed.push(name);
    }
    try {
      writeState(statePath, state);
    } catch (error: unknown) {
      io.err(`${name}: could not record the attempt in ${statePath}: ${messageOf(error)}`);
      if (!failed.includes(name)) io.err(`${name} WAS uploaded; do not upload it again (leave it out of --target)`);
    }
  }
  return { state, failed };
}

export async function publishCommand(io: Io, options: PublishOptions): Promise<number> {
  const workspace = mkdtempSync(join(tmpdir(), "sdkloom-publish-"));
  try {
    const project = await loadProject(io.cwd, io.config);
    const result = buildInMemory(project);
    writeBuild(io.cwd, result);
    reportBuilt(result, io);
    const version = project.config.version;
    const metadata: PackageMetadata = { ...(result.ir.doc === undefined ? {} : { description: result.ir.doc }), ...(project.config.publish ?? {}) };
    const selected = selectTargets(result.targets, options.targets);
    const packaged = selected.map((target) => languageModule(target.language).pack(project, target, metadata, join(workspace, target.name)));
    packaged.forEach((item) => writePackage(io.cwd, item, version, metadata, io));
    if (options.dryRun) {
      io.out("dry run: nothing uploaded");
      return 0;
    }
    if (!options.yes) {
      io.err("publishing uploads to public registries; run sdkloom publish --yes to do it (or --dry-run to only package)");
      return 1;
    }
    const statePath = join(containedPath(io.cwd, DIST, "dist directory"), STATE_FILE);
    const state = readState(statePath);
    const uploads = packaged.filter((item) => item.upload.manual === undefined);
    const done = uploads.filter((item) => publishedEntry(state, version, item.target.name, item.upload.registry) !== undefined);
    done.forEach((item) => io.out(`${item.target.name}: already published ${item.name}@${version} to ${item.upload.registry}; skipped`));
    const pending = uploads.filter((item) => !done.includes(item));
    const problems = preflightProblems(pending);
    if (problems.length > 0) {
      problems.forEach((problem) => io.err(problem));
      io.err("nothing uploaded");
      return 1;
    }
    packaged.filter((item) => item.upload.manual !== undefined).forEach((item) => io.out(`${item.target.name}: ${item.upload.manual ?? ""}`));
    if (pending.length === 0) {
      io.out(uploads.length === 0 ? "nothing to upload" : `nothing to upload: ${version} is already published to every selected registry`);
      return 0;
    }
    const outcome = await uploadAll(pending, version, statePath, state, io);
    if (outcome.failed.length === 0) return 0;
    const succeeded = pending.filter((item) => !outcome.failed.includes(item.target.name)).map((item) => item.target.name);
    io.err(`partial release of ${version}: ${succeeded.length === 0 ? "nothing was uploaded in this run" : `uploaded ${succeeded.join(", ")}`}; failed ${outcome.failed.join(", ")} (see ${DIST}/${STATE_FILE})`);
    io.err(`registries never accept a version twice, so only the failed targets are retried; fix the cause, then run: ${nextCommand(outcome.failed, project.workspaceSdk)}`);
    return 1;
  } catch (error: unknown) {
    io.err(messageOf(error));
    return 1;
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}
