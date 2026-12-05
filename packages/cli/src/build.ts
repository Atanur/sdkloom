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
import { DEFAULT_PROFILE, included, kitProfiles, type KitProfile } from "./profiles.ts";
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

function manifest(language: Language): { name: string; version: string; supports: string } {
  return JSON.parse(readFileSync(join(KITS_DIR, language, "kit.json"), "utf8")) as { name: string; version: string; supports: string };
}

/** The default line and variants of a language's kit (kits/<lang>/versions.json). */
export function profilesOf(language: Language): ReturnType<typeof kitProfiles> {
  return kitProfiles(join(KITS_DIR, language), manifest(language).supports);
}

function loadKit(language: Language, dir: string, extension: string, profile: KitProfile): KitFiles {
  const root = join(KITS_DIR, language);
  const { name, version, supports } = manifest(language);
  const files = listFiles(join(root, dir))
    .filter((path) => path.endsWith(extension) && included(profile, path))
    .map((path) => ({ path, text: readFileSync(join(root, dir, path), "utf8") }));
  // The default line keeps the manifest's range; a variant states its own.
  return { name, version, supports: profile.name === DEFAULT_PROFILE ? supports : profile.range, files };
}

export function loadTypeScriptKit(): Kit {
  return loadKit("typescript", "src", ".ts", profilesOf("typescript").base);
}

export function loadPythonKit(profile: KitProfile = profilesOf("python").base): PythonKit {
  return { ...loadKit("python", PYTHON_RUNTIME, ".py", profile), syntax: profile.strategies["syntax"] === "py27" ? "py27" : "py3" };
}

export function loadJavaKit(profile: KitProfile = profilesOf("java").base): JavaKit {
  return { ...loadKit("java", JAVA_RUNTIME, ".java", profile), release: profile.strategies["release"] ?? "11", transport: profile.strategies["transport"] ?? "JdkTransport" };
}

export interface TargetBuild {
  readonly language: Language;
  /** The language, or "<language>-<variant>" for a variant, e.g. "java-jdk8"; the key in sdkloom.lock.json. */
  readonly name: string;
  /** The kit line this target was generated for: its tested versions and strategies. */
  readonly profile: KitProfile;
  /** npm or PyPI name, or "groupId:artifactId". */
  readonly packageName: string;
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
  return {
    language: "typescript",
    name: "typescript",
    profile: profilesOf("typescript").base,
    packageName: target.package,
    outDir: target.outDir ?? "generated/typescript",
    files: output.files,
    lockFile: lockOf("typescript", ir, kit, output),
  };
}

type Sources = ReturnType<typeof extract>["middlewareSources"];

/** The kit line of a variant named in the config, or a clear error listing the ones that exist. */
function variantProfile(language: Language, variant: string): KitProfile {
  const { variants } = profilesOf(language);
  const found = variants.get(variant);
  if (found === undefined) {
    const known = [...variants.keys()];
    throw new ProjectError(`targets.${language}.variants.${variant}: the ${language} kit has no such variant${known.length === 0 ? "" : `; available: ${known.join(", ")}`}`);
  }
  return found;
}

function buildPython(project: Project, ir: Ir, middlewareSources: Sources, target: PythonTarget, variant?: string): TargetBuild {
  const profile = variant === undefined ? profilesOf("python").base : variantProfile("python", variant);
  const kit = loadPythonKit(profile);
  const settings = variant === undefined ? undefined : target.variants?.[variant];
  const packageName = variant === undefined ? target.package : (settings?.package ?? `${target.package}-${variant}`);
  const module = target.module ?? defaultModule(target.package);
  const middlewarePath = join(project.root, PYTHON_MIDDLEWARE_FILE);
  const output = generatePython({
    ir,
    middlewareSources,
    kit,
    packageName,
    module,
    version: project.config.version,
    sdkloomVersion: SDKLOOM_VERSION,
    source: project.config.source,
    ...(existsSync(middlewarePath) ? { middleware: readFileSync(middlewarePath, "utf8") } : {}),
  });
  const outDir = target.outDir ?? "generated/python";
  return {
    language: "python",
    name: variant === undefined ? "python" : `python-${variant}`,
    profile,
    packageName,
    outDir: variant === undefined ? outDir : (settings?.outDir ?? `${outDir}-${variant}`),
    files: output.files,
    lockFile: lockOf("python", ir, kit, output),
    module,
  };
}

function buildJava(project: Project, ir: Ir, middlewareSources: Sources, target: JavaTarget, variant?: string): TargetBuild {
  const profile = variant === undefined ? profilesOf("java").base : variantProfile("java", variant);
  const kit = loadJavaKit(profile);
  const settings = variant === undefined ? undefined : target.variants?.[variant];
  const segments = target.package.split(".");
  const groupId = target.groupId ?? (segments.slice(0, -1).join(".") || target.package);
  const baseArtifact = target.artifactId ?? segments.at(-1) ?? target.package;
  const artifactId = variant === undefined ? baseArtifact : (settings?.artifactId ?? `${baseArtifact}-${variant}`);
  const middlewarePath = join(project.root, JAVA_MIDDLEWARE_FILE);
  const output = generateJava({
    ir,
    middlewareSources,
    kit,
    javaPackage: target.package,
    groupId,
    artifactId,
    version: project.config.version,
    sdkloomVersion: SDKLOOM_VERSION,
    source: project.config.source,
    ...(existsSync(middlewarePath) ? { middleware: readFileSync(middlewarePath, "utf8") } : {}),
  });
  const outDir = target.outDir ?? "generated/java";
  return {
    language: "java",
    name: variant === undefined ? "java" : `java-${variant}`,
    profile,
    packageName: `${groupId}:${artifactId}`,
    outDir: variant === undefined ? outDir : (settings?.outDir ?? `${outDir}-${variant}`),
    files: output.files,
    lockFile: lockOf("java", ir, kit, output),
    module: target.package,
  };
}

export function buildInMemory(project: Project): BuildResult {
  const { typescript, python, java } = project.config.targets;
  if (typescript === undefined && python === undefined && java === undefined) {
    throw new ProjectError("no target configured; add targets.typescript, targets.python or targets.java to sdkloom.config.ts");
  }

  const { ir, middlewareSources } = extract(project.definition);
  const targets = [
    ...(typescript === undefined ? [] : [buildTypeScript(project, ir, middlewareSources, typescript)]),
    // Variants named in the config are built with the default package: same API, same version, own name.
    ...(python === undefined ? [] : [undefined, ...Object.keys(python.variants ?? {})].map((variant) => buildPython(project, ir, middlewareSources, python, variant))),
    ...(java === undefined ? [] : [undefined, ...Object.keys(java.variants ?? {})].map((variant) => buildJava(project, ir, middlewareSources, java, variant))),
  ];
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
