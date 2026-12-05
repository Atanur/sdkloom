// Builds the SDK in memory, writes it, and checks a previous build without writing anything.

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { canonicalJson, createFileTree, createLock, verifyLock, type FileTree, type LockFile } from "@sdkloom/codegen";
import { extract } from "@sdkloom/core";
import { generateTypeScript, type Kit } from "@sdkloom/gen-typescript";
import { apiSurface, type Ir } from "@sdkloom/ir";
import { listFiles } from "./io.ts";
import { ProjectError, type Project } from "./project.ts";

export const SDKLOOM_VERSION = "0.1.0";
export const LOCK_FILE = "sdkloom.lock.json";
export const API_FILE = "api.json";
const DEFAULT_OUT_DIR = "generated/typescript";
const KIT_DIR = join(import.meta.dirname, "..", "..", "..", "kits", "typescript");

export function loadTypeScriptKit(): Kit {
  const manifest = JSON.parse(readFileSync(join(KIT_DIR, "kit.json"), "utf8")) as { name: string; version: string; supports: string };
  const files = listFiles(join(KIT_DIR, "src"))
    .filter((path) => path.endsWith(".ts"))
    .map((path) => ({ path, text: readFileSync(join(KIT_DIR, "src", path), "utf8") }));
  return { name: manifest.name, version: manifest.version, supports: manifest.supports, files };
}

export interface BuildResult {
  readonly ir: Ir;
  readonly outDir: string;
  readonly files: FileTree;
  readonly lockFile: LockFile;
  /** Canonical text of sdkloom.lock.json. */
  readonly lock: string;
  /** Canonical text of api.json. */
  readonly api: string;
}

export function buildInMemory(project: Project): BuildResult {
  const target = project.config.targets.typescript;
  if (target === undefined) throw new ProjectError("no target configured; add targets.typescript to sdkloom.config.ts");

  const { ir, middlewareSources } = extract(project.definition);
  const kit = loadTypeScriptKit();
  const output = generateTypeScript({
    ir,
    middlewareSources,
    kit,
    packageName: target.package,
    version: project.config.version,
    sdkloomVersion: SDKLOOM_VERSION,
    source: project.config.source,
  });
  const lockFile = createLock({
    sdkloom: SDKLOOM_VERSION,
    profile: `typescript@${kit.supports}`,
    ir,
    kits: [{ name: kit.name, version: kit.version, content: kit.files.map((file) => `${file.path}\n${file.text}`).join("\n") }],
    blocks: output.blocks,
    files: output.files,
    trace: output.trace,
  });
  return {
    ir,
    outDir: target.outDir ?? DEFAULT_OUT_DIR,
    files: output.files,
    lockFile,
    lock: canonicalJson(lockFile),
    api: canonicalJson(apiSurface(ir)),
  };
}

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** Replaces the output directory and writes the lock and API surface next to the config. */
export function writeBuild(root: string, result: BuildResult): void {
  const outDir = join(root, result.outDir);
  rmSync(outDir, { recursive: true, force: true });
  result.files.forEach((text, path) => write(join(outDir, path), text));
  write(join(root, LOCK_FILE), result.lock);
  write(join(root, API_FILE), result.api);
}

function readTree(dir: string): FileTree {
  return createFileTree(listFiles(dir).map((path): [string, string] => [path, readFileSync(join(dir, path), "utf8")]));
}

/** Differences between a fresh in-memory build and what is on disk. Empty means up to date. */
export function checkBuild(root: string, result: BuildResult): string[] {
  const issues: string[] = [];
  const compare = (file: string, expected: string): void => {
    const path = join(root, file);
    if (!existsSync(path)) issues.push(`${file} is missing; run sdkloom build`);
    else if (readFileSync(path, "utf8") !== expected) issues.push(`${file} is out of date; run sdkloom build`);
  };
  compare(LOCK_FILE, result.lock);
  compare(API_FILE, result.api);

  const outDir = join(root, result.outDir);
  if (existsSync(outDir)) verifyLock(result.lockFile, readTree(outDir)).forEach((message) => issues.push(`${result.outDir}: ${message}`));
  return issues;
}
