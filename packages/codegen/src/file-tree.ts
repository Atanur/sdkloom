// An in-memory set of generated files. Generators return a FileTree; writing to disk is a separate step.

/** Relative POSIX path → file content, always sorted by path. */
export type FileTree = ReadonlyMap<string, string>;

function isRelativePosixPath(path: string): boolean {
  if (path === "" || path.startsWith("/") || path.includes("\\")) return false;
  return path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

function byPath(a: readonly [string, string], b: readonly [string, string]): number {
  if (a[0] === b[0]) return 0;
  return a[0] < b[0] ? -1 : 1;
}

export function createFileTree(entries: Iterable<readonly [string, string]>): FileTree {
  const files = new Map<string, string>();
  for (const [path, content] of entries) {
    if (!isRelativePosixPath(path)) throw new Error(`invalid path "${path}": use a relative POSIX path`);
    if (content.includes("\r")) throw new Error(`${path} contains CR characters; generated files must use LF`);
    if (files.has(path)) throw new Error(`duplicate path ${path}`);
    files.set(path, content);
  }
  return new Map([...files.entries()].sort(byPath));
}
