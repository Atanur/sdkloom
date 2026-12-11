// sdkloom.lock.json: records exactly what a build used and produced (docs/07-language-kits.md §4).

import { canonicalJson } from "./canonical-json.ts";
import type { FileTree } from "./file-tree.ts";
import { sha256 } from "./hash.ts";

export interface LockKitInput {
  readonly name: string;
  readonly version: string;
  readonly content: string;
}

export interface LockBlockInput {
  readonly id: string;
  readonly strategy?: string;
  readonly versions: string;
  readonly code: string;
}

export interface LockInput {
  readonly sdkloom: string;
  readonly profile: string;
  readonly ir: unknown;
  readonly kits: readonly LockKitInput[];
  readonly blocks: readonly LockBlockInput[];
  readonly files: FileTree;
  /** Output path → where its content came from ("block:http.send", "ir:operations.getOrder"). */
  readonly trace: ReadonlyMap<string, readonly string[]>;
}

export interface LockedKit {
  readonly name: string;
  readonly version: string;
  readonly sha256: string;
}

export interface LockedBlock {
  readonly id: string;
  readonly strategy?: string;
  readonly versions: string;
  readonly sha256: string;
}

export interface LockedFile {
  readonly path: string;
  readonly sha256: string;
  readonly from: readonly string[];
}

export interface LockFile {
  readonly sdkloom: string;
  readonly profile: string;
  readonly ir: { readonly sha256: string };
  readonly kits: readonly LockedKit[];
  readonly blocks: readonly LockedBlock[];
  readonly files: readonly LockedFile[];
  readonly output: { readonly sha256: string };
}

function compareText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function createLock(input: LockInput): LockFile {
  const kits = input.kits
    .map((kit) => ({ name: kit.name, version: kit.version, sha256: sha256(kit.content) }))
    .sort((a, b) => compareText(a.name, b.name));

  const blocks = input.blocks
    .map((block) => ({
      id: block.id,
      ...(block.strategy === undefined ? {} : { strategy: block.strategy }),
      versions: block.versions,
      sha256: sha256(block.code),
    }))
    .sort((a, b) => compareText(a.id, b.id) || compareText(a.versions, b.versions));

  const files = [...input.files.entries()].map(([path, content]) => ({
    path,
    sha256: sha256(content),
    from: [...new Set(input.trace.get(path) ?? [])].sort(compareText),
  }));

  return {
    sdkloom: input.sdkloom,
    profile: input.profile,
    ir: { sha256: sha256(canonicalJson(input.ir)) },
    kits,
    blocks,
    files,
    output: { sha256: sha256(canonicalJson(files)) },
  };
}

/** Compares generated files with a lock. Returns one message per difference, sorted. */
export function verifyLock(lock: LockFile, files: FileTree): string[] {
  const locked = new Set(lock.files.map((file) => file.path));
  const differences = lock.files.flatMap((file) => {
    const content = files.get(file.path);
    if (content === undefined) return [`missing: ${file.path}`];
    return sha256(content) === file.sha256 ? [] : [`modified: ${file.path}`];
  });
  const unexpected = [...files.keys()].filter((path) => !locked.has(path)).map((path) => `unexpected: ${path}`);
  return [...differences, ...unexpected];
}

/**
 * A copy of `lock` that also records `extra` (files added to a target after its generator ran, such as the agent
 * guidance), each traced to `from`. A path already locked is replaced; files stay sorted by path like a FileTree.
 */
export function withLockedFiles(lock: LockFile, extra: FileTree, from: readonly string[]): LockFile {
  const added = [...extra.entries()].map(([path, content]) => ({ path, sha256: sha256(content), from: [...new Set(from)].sort(compareText) }));
  const files = [...lock.files.filter((file) => !extra.has(file.path)), ...added].sort((a, b) => compareText(a.path, b.path));
  return { ...lock, files, output: { sha256: sha256(canonicalJson(files)) } };
}
