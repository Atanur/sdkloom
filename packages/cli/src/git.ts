// The few git reads sdkloom needs: an earlier version of a file and whether a tag exists. Git is run as a tool.

import { spawnSync } from "node:child_process";

export const GIT = process.env["SDKLOOM_GIT"] ?? "git";

/** The text of a file (relative to cwd) at a git ref, or undefined when the ref or the file does not exist. */
export function gitShow(cwd: string, ref: string, file: string): string | undefined {
  const result = spawnSync(GIT, ["show", `${ref}:./${file}`], { cwd, encoding: "utf8" });
  return result.status === 0 ? result.stdout : undefined;
}

export function gitHasRef(cwd: string, ref: string): boolean {
  return spawnSync(GIT, ["rev-parse", "-q", "--verify", `${ref}^{commit}`], { cwd, encoding: "utf8" }).status === 0;
}

/** Files under a directory (relative to cwd) at a git ref, relative to that directory. */
export function gitListFiles(cwd: string, ref: string, dir: string): string[] {
  const result = spawnSync(GIT, ["ls-tree", "-r", "--name-only", ref, "--", dir], { cwd, encoding: "utf8" });
  if (result.status !== 0) return [];
  return result.stdout
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => line.slice(dir.length + 1));
}
