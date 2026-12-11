// What every language target shares: kit files and lines, the lock entry, and the shape of a built target.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createLock, type FileTree, type LockFile } from "@sdkloom/codegen";
import type { Ir } from "@sdkloom/ir";
import { listFiles } from "./io.ts";
import { DEFAULT_PROFILE, included, kitProfiles, type KitProfile } from "./profiles.ts";
import { ProjectError } from "./project.ts";

export const SDKLOOM_VERSION = "0.4.0";
export const LOCK_FILE = "sdkloom.lock.json";
export const API_FILE = "api.json";
export const PYTHON_MIDDLEWARE_FILE = "custom/python/middleware.py";
export const JAVA_MIDDLEWARE_FILE = "custom/java/Middlewares.java";
export const GO_MIDDLEWARE_FILE = "custom/go/middleware.go";
export const RUST_MIDDLEWARE_FILE = "custom/rust/middleware.rs";
export const CSHARP_MIDDLEWARE_FILE = "custom/csharp/Middleware.cs";
export const KITS_DIR = join(import.meta.dirname, "..", "..", "..", "kits");
export const PYTHON_RUNTIME = join("src", "sdkloom_runtime");
export const JAVA_RUNTIME = join("src", "dev", "sdkloom", "runtime");

export type Language = "typescript" | "python" | "java" | "go" | "rust" | "csharp";

export interface KitFiles {
  readonly name: string;
  readonly version: string;
  readonly supports: string;
  readonly files: readonly { readonly path: string; readonly text: string }[];
}

export function manifest(language: Language): { name: string; version: string; supports: string } {
  return JSON.parse(readFileSync(join(KITS_DIR, language, "kit.json"), "utf8")) as { name: string; version: string; supports: string };
}

/** The default line and variants of a language's kit (kits/<lang>/versions.json). */
export function profilesOf(language: Language): ReturnType<typeof kitProfiles> {
  return kitProfiles(join(KITS_DIR, language), manifest(language).supports);
}

export function loadKit(language: Language, dir: string, extension: string, profile: KitProfile): KitFiles {
  const root = join(KITS_DIR, language);
  const { name, version, supports } = manifest(language);
  const files = listFiles(join(root, dir))
    .filter((path) => path.endsWith(extension) && included(profile, path))
    .map((path) => ({ path, text: readFileSync(join(root, dir, path), "utf8").replace(/\r\n/g, "\n") }));
  // The default line keeps the manifest's range; a variant states its own.
  return { name, version, supports: profile.name === DEFAULT_PROFILE ? supports : profile.range, files };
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
  /** The target also has an async client, so every scenario runs through it too (sdkloom test shows a column for it). */
  readonly async?: boolean;
  /** The import name: the Python module or the Java package. */
  readonly module?: string;
}

export interface Generated {
  readonly files: FileTree;
  readonly trace: ReadonlyMap<string, readonly string[]>;
  readonly blocks: Parameters<typeof createLock>[0]["blocks"];
}

export function lockOf(language: Language, ir: Ir, kit: KitFiles, output: Generated): LockFile {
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

/** The kit line of a variant named in the config, or a clear error listing the ones that exist. */
export function variantProfile(language: Language, variant: string): KitProfile {
  const { variants } = profilesOf(language);
  const found = variants.get(variant);
  if (found === undefined) {
    const known = [...variants.keys()];
    throw new ProjectError(`targets.${language}.variants.${variant}: the ${language} kit has no such variant${known.length === 0 ? "" : `; available: ${known.join(", ")}`}`);
  }
  return found;
}

/** The default target and every variant the config names: same API, same version, own name. */
export function withVariants<T>(variants: Readonly<Record<string, unknown>> | undefined, build: (variant: string | undefined) => T): T[] {
  return [undefined, ...Object.keys(variants ?? {})].map(build);
}
