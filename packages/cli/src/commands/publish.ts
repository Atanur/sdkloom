// sdkloom publish [--dry-run] [--yes] — packages every target (npm tarball, Python wheel, Maven Central bundle) with an
// SBOM into dist/, then uploads them. Uploading needs --yes, complete metadata, a token per registry and, for Maven
// Central, gpg signatures (SDKLOOM_GPG_KEY). Every check runs before the first upload.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pep440 } from "@sdkloom/gen-python";
import { cycloneDx, mavenBundle, mavenFiles, npmPackage, purl, pythonWheel, type Artifact, type PackageMetadata } from "@sdkloom/packager";
import { buildInMemory, SDKLOOM_VERSION, writeBuild, type TargetBuild } from "../build.ts";
import { plural, type Io } from "../io.ts";
import { compileJava, javadoc, javaSources } from "../java.ts";
import { loadProject, type Project } from "../project.ts";
import { centralUpload, npmUpload, pypiUpload, type Upload } from "../registries.ts";
import { messageOf, reportBuilt } from "./build.ts";

const DIST = "dist";
const GPG = process.env["SDKLOOM_GPG"] ?? "gpg";

interface Packaged {
  readonly target: TargetBuild;
  readonly artifact: Artifact;
  readonly upload: Upload;
  readonly name: string;
}

function readTree(dir: string, keep: (path: string) => boolean): Map<string, Uint8Array> {
  return new Map(
    readdirSync(dir, { recursive: true })
      .filter(keep)
      .map((path) => [path, readFileSync(join(dir, path))]),
  );
}

/** Detached ASCII-armoured gpg signatures, or undefined when no signing key is configured. */
function sign(files: ReadonlyMap<string, Uint8Array>, workspace: string): Map<string, string> | undefined {
  const key = process.env["SDKLOOM_GPG_KEY"];
  if (key === undefined) return undefined;
  const signatures = new Map<string, string>();
  for (const [name, bytes] of files) {
    const path = join(workspace, name);
    writeFileSync(path, bytes);
    const result = spawnSync(GPG, ["--batch", "--yes", "--armor", "--detach-sign", "--local-user", key, "--output", `${path}.asc`, path], { encoding: "utf8" });
    if (result.status !== 0) throw new Error(`gpg could not sign ${name}: ${result.error?.message ?? result.stderr.trim()}`);
    signatures.set(name, readFileSync(`${path}.asc`, "utf8"));
  }
  return signatures;
}

/** 12345 → "12.1 kB": what a user downloads. */
export function kilobytes(size: number): string {
  return `${(size / 1024).toFixed(1)} kB`;
}

function packageTarget(project: Project, target: TargetBuild, metadata: PackageMetadata, workspace: string): Packaged {
  const version = project.config.version;
  const files = new Map([...target.files].map(([path, text]): [string, string] => [path, text]));
  if (target.language === "typescript") {
    const artifact = npmPackage(files, metadata);
    const manifest = artifact.manifest as { name: string; version: string };
    return { target, artifact, upload: npmUpload(artifact, manifest), name: manifest.name };
  }
  if (target.language === "python") {
    const name = target.packageName;
    const supports = pep440(target.lockFile.profile.slice(target.lockFile.profile.indexOf("@") + 1));
    const pythonTag = target.profile.strategies["syntax"] === "py27" ? "py2" : "py3";
    const artifact = pythonWheel(files, { name, module: target.module ?? "", version, requiresPython: supports, generator: `sdkloom ${SDKLOOM_VERSION}`, pythonTag }, metadata);
    return { target, artifact, upload: pypiUpload(artifact, name, version, pythonTag), name };
  }
  const javaPackage = target.module ?? "";
  const [groupId = "", artifactId = ""] = target.packageName.split(":");
  const release = target.profile.strategies["release"];
  const sourceRoot = join(project.root, target.outDir, "src", "main", "java");
  const classes = join(workspace, "classes");
  const compiled = compileJava(javaSources(sourceRoot), classes, [], release);
  if (!compiled.ok) throw new Error(`the generated Java SDK does not compile:\n${compiled.output}`);
  const docs = join(workspace, "javadoc");
  const documented = javadoc(javaSources(sourceRoot), docs, release);
  if (!documented.ok) throw new Error(`javadoc failed:\n${documented.output}`);
  const input = {
    groupId,
    artifactId,
    version,
    javaPackage,
    pom: files.get("pom.xml") ?? "",
    classes: readTree(classes, (path) => path.endsWith(".class")),
    sources: new Map([...readTree(sourceRoot, (path) => path.endsWith(".java"))].map(([path, bytes]): [string, string] => [path, new TextDecoder().decode(bytes)])),
    javadoc: readTree(docs, (path) => /\.(html|css|js|png|svg)$/.test(path)),
  };
  const signingDir = join(workspace, "signing");
  mkdirSync(signingDir, { recursive: true });
  const signatures = sign(mavenFiles(input, metadata), signingDir);
  const artifact = mavenBundle({ ...input, ...(signatures === undefined ? {} : { signatures }) }, metadata);
  return { target, artifact, upload: centralUpload(artifact, `${groupId}:${artifactId}:${version}`), name: `${groupId}:${artifactId}` };
}

export async function publishCommand(io: Io, dryRun: boolean, yes: boolean): Promise<number> {
  const workspace = mkdtempSync(join(tmpdir(), "sdkloom-publish-"));
  try {
    const project = await loadProject(io.cwd);
    const result = buildInMemory(project);
    writeBuild(io.cwd, result);
    reportBuilt(result, io);
    const metadata: PackageMetadata = { ...(result.ir.doc === undefined ? {} : { description: result.ir.doc }), ...(project.config.publish ?? {}) };
    const packaged = result.targets.map((target) => packageTarget(project, target, metadata, join(workspace, target.name)));
    for (const item of packaged) {
      const dir = join(io.cwd, DIST, item.target.name);
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, item.artifact.fileName), item.artifact.bytes);
      const kit = item.target.lockFile.kits[0];
      writeFileSync(
        join(dir, "bom.cdx.json"),
        cycloneDx({
          name: item.name,
          version: project.config.version,
          purl: item.target.language === "java" ? purl("java", item.name.split(":")[1] ?? "", project.config.version, item.name.split(":")[0]) : purl(item.target.language, item.name, project.config.version),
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
    const problems = packaged.flatMap((item) => [
      ...item.artifact.missing.map((field) => `${item.target.name}: ${field === "signatures" ? "unsigned; set SDKLOOM_GPG_KEY to sign with gpg" : `add publish.${field} to sdkloom.config.ts`}`),
      ...(process.env[item.upload.tokenVariable] === undefined ? [`${item.target.name}: set ${item.upload.tokenVariable}`] : []),
    ]);
    if (problems.length > 0) {
      problems.forEach((problem) => io.err(problem));
      io.err("nothing uploaded");
      return 1;
    }
    for (const item of packaged) {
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
