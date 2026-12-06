// Builds every configured target in memory, writes them, and checks a previous build without writing anything.

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { canonicalJson, createFileTree, verifyLock, type FileTree } from "@sdkloom/codegen";
import { extract } from "@sdkloom/core";
import { apiSurface, type Ir } from "@sdkloom/ir";
import { listFiles, containedPath } from "./io.ts";
import { API_FILE, LOCK_FILE, type TargetBuild } from "./kits.ts";
import { LANGUAGE_MODULES } from "./languages/index.ts";
import { ProjectError, type Project } from "./project.ts";

export {
  API_FILE,
  defaultModule,
  JAVA_MIDDLEWARE_FILE,
  KITS_DIR,
  LOCK_FILE,
  profilesOf,
  PYTHON_MIDDLEWARE_FILE,
  SDKLOOM_VERSION,
  type Language,
  type TargetBuild,
} from "./kits.ts";

export interface BuildResult {
  readonly ir: Ir;
  readonly targets: readonly TargetBuild[];
  /** Canonical text of sdkloom.lock.json. */
  readonly lock: string;
  /** Canonical text of api.json. */
  readonly api: string;
}

export function buildInMemory(project: Project): BuildResult {
  const configured = LANGUAGE_MODULES.filter((module) => project.config.targets[module.language] !== undefined);
  if (configured.length === 0) {
    throw new ProjectError(`no target configured; add ${LANGUAGE_MODULES.map((module) => `targets.${module.language}`).join(", ")} to sdkloom.config.ts`);
  }
  const { ir, middlewareSources, logicSources } = extract(project.definition);
  const targets = configured.flatMap((module) => module.build({ project, ir, middlewareSources, logicSources }));
  return {
    ir,
    targets,
    lock: canonicalJson({ targets: Object.fromEntries(targets.map((target) => [target.name, target.lockFile])) }),
    api: canonicalJson(apiSurface(ir)),
  };
}

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** Replaces every output directory and writes the lock and API surface next to the config. */
export function writeBuild(root: string, result: BuildResult): void {
  for (const target of result.targets) {
    const outDir = containedPath(root, target.outDir, `${target.name} outDir`);
    rmSync(outDir, { recursive: true, force: true });
    target.files.forEach((text, path) => write(containedPath(outDir, path, `${target.name} file`), text));
  }
  write(join(root, LOCK_FILE), result.lock);
  write(join(root, API_FILE), result.api);
}

/** Bytecode caches appear whenever Python imports the package; they are not part of the build. */
const isCache = (path: string): boolean => path.split("/").includes("__pycache__");

function readTree(dir: string): FileTree {
  return createFileTree(
    listFiles(dir)
      .filter((path) => !isCache(path))
      .map((path): [string, string] => [path, readFileSync(join(dir, path), "utf8")]),
  );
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

  for (const target of result.targets) {
    const outDir = containedPath(root, target.outDir, `${target.name} outDir`);
    if (existsSync(outDir)) verifyLock(target.lockFile, readTree(outDir)).forEach((message) => issues.push(`${target.outDir}: ${message}`));
  }
  return issues;
}
