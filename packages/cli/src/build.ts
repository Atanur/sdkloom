// Builds every configured target in memory, writes them, and checks a previous build without writing anything.

import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { canonicalJson, createFileTree, verifyLock, type FileTree } from "@sdkloom/codegen";
import { extract } from "@sdkloom/core";
import { apiSurface, type Ir } from "@sdkloom/ir";
import { listFiles, containedPath, toPosix } from "./io.ts";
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

/** What a build never replaces: the project's own sources and results sit at these paths below the project root. */
const PROTECTED_PATHS = ["sdkloom.config.ts", LOCK_FILE, API_FILE, "sdk", "tests", "scenarios", "node_modules", ".git"];

const overlaps = (a: string, b: string): boolean => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);

/** `path` or, when it does not exist yet, its nearest existing ancestor, with every symbolic link resolved. */
function realAncestor(path: string): string {
  let current = path;
  while (!existsSync(current)) current = dirname(current);
  return realpathSync(current);
}

/**
 * The output directory of a target, checked before anything is deleted: inside the project root and not the root
 * itself, not the project's own files (config, definition, tests, scenarios, lock, api surface), not reached through a
 * symbolic link that leaves the root, and not overlapping another target's directory.
 */
function outputDir(root: string, target: TargetBuild, others: readonly TargetBuild[]): string {
  const what = `${target.name} outDir`;
  const outDir = containedPath(root, target.outDir, what);
  const inside = toPosix(relative(root, outDir));
  const protectedPath = PROTECTED_PATHS.find((path) => overlaps(inside, path));
  if (protectedPath !== undefined) throw new Error(`${what} ${target.outDir} overlaps ${protectedPath}, which a build never replaces`);
  const outside = relative(realpathSync(root), realAncestor(outDir));
  if (outside === ".." || outside.startsWith(`..${sep}`) || isAbsolute(outside)) throw new Error(`${what} ${target.outDir} leaves ${root} through a symbolic link`);
  const clash = others.find((other) => other !== target && overlaps(inside, toPosix(relative(root, containedPath(root, other.outDir, `${other.name} outDir`)))));
  if (clash !== undefined) throw new Error(`${what} ${target.outDir} overlaps the outDir of ${clash.name}`);
  return outDir;
}

/**
 * Replaces every output directory and writes the lock and API surface next to the config. Every path is checked first and
 * every target is written to a staging directory beside its output; the old output is replaced only once all of them are
 * complete, so a refused path or a failure while writing deletes nothing.
 */
export function writeBuild(root: string, result: BuildResult): void {
  const outDirs = result.targets.map((target) => outputDir(root, target, result.targets));
  const staged = outDirs.map((outDir) => `${outDir}.sdkloom-staging`);
  try {
    result.targets.forEach((target, index) => {
      const staging = staged[index] as string;
      rmSync(staging, { recursive: true, force: true });
      mkdirSync(staging, { recursive: true });
      target.files.forEach((text, path) => write(containedPath(staging, path, `${target.name} file`), text));
    });
  } catch (error: unknown) {
    staged.forEach((staging) => rmSync(staging, { recursive: true, force: true }));
    throw error;
  }
  outDirs.forEach((outDir, index) => {
    rmSync(outDir, { recursive: true, force: true });
    renameSync(staged[index] as string, outDir);
  });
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
