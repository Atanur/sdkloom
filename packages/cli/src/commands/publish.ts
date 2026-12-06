// sdkloom publish [--dry-run] [--yes] — packages every target (npm tarball, Python wheel, Maven Central bundle) with an
// SBOM into dist/, then uploads them. Uploading needs --yes, complete metadata, a token per registry and, for Maven
// Central, gpg signatures (SDKLOOM_GPG_KEY). Every check runs before the first upload.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { cycloneDx, type PackageMetadata } from "@sdkloom/packager";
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

export async function publishCommand(io: Io, dryRun: boolean, yes: boolean): Promise<number> {
  const workspace = mkdtempSync(join(tmpdir(), "sdkloom-publish-"));
  try {
    const project = await loadProject(io.cwd);
    const result = buildInMemory(project);
    writeBuild(io.cwd, result);
    reportBuilt(result, io);
    const metadata: PackageMetadata = { ...(result.ir.doc === undefined ? {} : { description: result.ir.doc }), ...(project.config.publish ?? {}) };
    const packaged = result.targets.map((target) => languageModule(target.language).pack(project, target, metadata, join(workspace, target.name)));
    for (const item of packaged) {
      const dist = containedPath(io.cwd, DIST, "dist directory");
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
          version: project.config.version,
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
    if (dryRun) {
      io.out("dry run: nothing uploaded");
      return 0;
    }
    if (!yes) {
      io.err("publishing uploads to public registries; run sdkloom publish --yes to do it (or --dry-run to only package)");
      return 1;
    }
    const uploads = packaged.filter((item) => item.upload.manual === undefined);
    const problems = uploads.flatMap((item) => [
      ...item.artifact.missing.map((field) => `${item.target.name}: ${field === "signatures" ? "unsigned; set SDKLOOM_GPG_KEY to sign with gpg" : `add publish.${field} to sdkloom.config.ts`}`),
      ...(process.env[item.upload.tokenVariable] === undefined ? [`${item.target.name}: set ${item.upload.tokenVariable}`] : []),
    ]);
    if (problems.length > 0) {
      problems.forEach((problem) => io.err(problem));
      io.err("nothing uploaded");
      return 1;
    }
    packaged.filter((item) => item.upload.manual !== undefined).forEach((item) => io.out(`${item.target.name}: ${item.upload.manual ?? ""}`));
    for (const item of uploads) {
      io.out(`published ${item.name}@${project.config.version}: ${await item.upload.send(process.env[item.upload.tokenVariable] ?? "")}`);
    }
    return 0;
  } catch (error: unknown) {
    io.err(messageOf(error));
    return 1;
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}
