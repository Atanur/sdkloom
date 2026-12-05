// Builds every configured target in memory, writes them, and checks a previous build without writing anything.

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { canonicalJson, createFileTree, createLock, verifyLock, type FileTree, type LockFile } from "@sdkloom/codegen";
import { extract, type JavaTarget, type PythonTarget, type TypeScriptTarget } from "@sdkloom/core";
import { generateJava, type JavaKit } from "@sdkloom/gen-java";
import { generatePython, type PythonKit } from "@sdkloom/gen-python";
import { generateTypeScript, type Kit } from "@sdkloom/gen-typescript";
import { apiSurface, type Ir } from "@sdkloom/ir";
import { listFiles } from "./io.ts";
import { ProjectError, type Project } from "./project.ts";

export const SDKLOOM_VERSION = "0.1.0";
export const LOCK_FILE = "sdkloom.lock.json";
export const API_FILE = "api.json";
export const PYTHON_MIDDLEWARE_FILE = "custom/python/middleware.py";
export const JAVA_MIDDLEWARE_FILE = "custom/java/Middlewares.java";
export const KITS_DIR = join(import.meta.dirname, "..", "..", "..", "kits");
const PYTHON_RUNTIME = join("src", "sdkloom_runtime");
const JAVA_RUNTIME = join("src", "dev", "sdkloom", "runtime");

export type Language = "typescript" | "python" | "java";

interface KitFiles {
  readonly name: string;
  readonly version: string;
  readonly supports: string;
  readonly files: readonly { readonly path: string; readonly text: string }[];
}

function loadKit(language: Language, dir: string, extension: string): KitFiles {
  const root = join(KITS_DIR, language);
  const manifest = JSON.parse(readFileSync(join(root, "kit.json"), "utf8")) as { name: string; version: string; supports: string };
  const files = listFiles(join(root, dir))
    .filter((path) => path.endsWith(extension))
    .map((path) => ({ path, text: readFileSync(join(root, dir, path), "utf8") }));
  return { name: manifest.name, version: manifest.version, supports: manifest.supports, files };
}

export function loadTypeScriptKit(): Kit {
  return loadKit("typescript", "src", ".ts");
}

export function loadPythonKit(): PythonKit {
  return loadKit("python", PYTHON_RUNTIME, ".py");
}

export function loadJavaKit(): JavaKit {
  return loadKit("java", JAVA_RUNTIME, ".java");
}

export interface TargetBuild {
  readonly language: Language;
  readonly outDir: string;
  readonly files: FileTree;
  readonly lockFile: LockFile;
  /** The import name: the Python module or the Java package. */
  readonly module?: string;
}

export interface BuildResult {
  readonly ir: Ir;
  readonly targets: readonly TargetBuild[];
  /** Canonical text of sdkloom.lock.json. */
  readonly lock: string;
  /** Canonical text of api.json. */
  readonly api: string;
}

interface Generated {
  readonly files: FileTree;
  readonly trace: ReadonlyMap<string, readonly string[]>;
  readonly blocks: Parameters<typeof createLock>[0]["blocks"];
}

function lockOf(language: Language, ir: Ir, kit: KitFiles, output: Generated): LockFile {
  return createLock({
    sdkloom: SDKLOOM_VERSION,
    profile: `${language}@${kit.supports}`,
    ir,
    kits: [{ name: kit.name, version: kit.version, content: kit.files.map((file) => `${file.path}\n${file.text}`).join("\n") }],
    blocks: output.blocks,
    files: output.files,
    trace: output.trace,
  });
}

/** "@acme/payments-sdk" → "payments_sdk" */
export function defaultModule(packageName: string): string {
  return packageName.replace(/^@[^/]+\//, "").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").toLowerCase();
}

function buildTypeScript(project: Project, ir: Ir, middlewareSources: ReturnType<typeof extract>["middlewareSources"], target: TypeScriptTarget): TargetBuild {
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
  return { language: "typescript", outDir: target.outDir ?? "generated/typescript", files: output.files, lockFile: lockOf("typescript", ir, kit, output) };
}

type Sources = ReturnType<typeof extract>["middlewareSources"];

function buildPython(project: Project, ir: Ir, middlewareSources: Sources, target: PythonTarget): TargetBuild {
  const kit = loadPythonKit();
  const module = target.module ?? defaultModule(target.package);
  const middlewarePath = join(project.root, PYTHON_MIDDLEWARE_FILE);
  const output = generatePython({
    ir,
    middlewareSources,
    kit,
    packageName: target.package,
    module,
    version: project.config.version,
    sdkloomVersion: SDKLOOM_VERSION,
    source: project.config.source,
    ...(existsSync(middlewarePath) ? { middleware: readFileSync(middlewarePath, "utf8") } : {}),
  });
  return { language: "python", outDir: target.outDir ?? "generated/python", files: output.files, lockFile: lockOf("python", ir, kit, output), module };
}

function buildJava(project: Project, ir: Ir, middlewareSources: Sources, target: JavaTarget): TargetBuild {
  const kit = loadJavaKit();
  const segments = target.package.split(".");
  const middlewarePath = join(project.root, JAVA_MIDDLEWARE_FILE);
  const output = generateJava({
    ir,
    middlewareSources,
    kit,
    javaPackage: target.package,
    groupId: target.groupId ?? (segments.slice(0, -1).join(".") || target.package),
    artifactId: target.artifactId ?? segments.at(-1) ?? target.package,
    version: project.config.version,
    sdkloomVersion: SDKLOOM_VERSION,
    source: project.config.source,
    ...(existsSync(middlewarePath) ? { middleware: readFileSync(middlewarePath, "utf8") } : {}),
  });
  return { language: "java", outDir: target.outDir ?? "generated/java", files: output.files, lockFile: lockOf("java", ir, kit, output), module: target.package };
}

export function buildInMemory(project: Project): BuildResult {
  const { typescript, python, java } = project.config.targets;
  if (typescript === undefined && python === undefined && java === undefined) {
    throw new ProjectError("no target configured; add targets.typescript, targets.python or targets.java to sdkloom.config.ts");
  }

  const { ir, middlewareSources } = extract(project.definition);
  const targets = [
    ...(typescript === undefined ? [] : [buildTypeScript(project, ir, middlewareSources, typescript)]),
    ...(python === undefined ? [] : [buildPython(project, ir, middlewareSources, python)]),
    ...(java === undefined ? [] : [buildJava(project, ir, middlewareSources, java)]),
  ];
  return {
    ir,
    targets,
    lock: canonicalJson({ targets: Object.fromEntries(targets.map((target) => [target.language, target.lockFile])) }),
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
    const outDir = join(root, target.outDir);
    rmSync(outDir, { recursive: true, force: true });
    target.files.forEach((text, path) => write(join(outDir, path), text));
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
    const outDir = join(root, target.outDir);
    if (existsSync(outDir)) verifyLock(target.lockFile, readTree(outDir)).forEach((message) => issues.push(`${target.outDir}: ${message}`));
  }
  return issues;
}
