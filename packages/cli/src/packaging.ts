// Helpers language modules share when packaging: reading compiled trees and gpg signatures.

import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { containedPath } from "./io.ts";

const GPG = process.env["SDKLOOM_GPG"] ?? "gpg";

/** Every file under dir that keep() accepts, by path relative to dir. */
export function readTree(dir: string, keep: (path: string) => boolean): Map<string, Uint8Array> {
  return new Map(
    readdirSync(dir, { recursive: true })
      .filter(keep)
      .map((path) => [path, readFileSync(join(dir, path))]),
  );
}

/** Detached ASCII-armoured gpg signatures, or undefined when no signing key is configured. */
export function sign(files: ReadonlyMap<string, Uint8Array>, workspace: string): Map<string, string> | undefined {
  const key = process.env["SDKLOOM_GPG_KEY"];
  if (key === undefined) return undefined;
  const signatures = new Map<string, string>();
  for (const [name, bytes] of files) {
    const path = containedPath(workspace, name, `signed file ${JSON.stringify(name)}`);
    writeFileSync(path, bytes);
    const result = spawnSync(GPG, ["--batch", "--yes", "--armor", "--detach-sign", "--local-user", key, "--output", `${path}.asc`, "--", path], { encoding: "utf8" });
    if (result.status !== 0) throw new Error(`gpg could not sign ${name}: ${result.error?.message ?? result.stderr.trim()}`);
    signatures.set(name, readFileSync(`${path}.asc`, "utf8"));
  }
  return signatures;
}

/** Prints a tool's output line by line, without blank lines. */
export function printOutput(text: string, out: (line: string) => void): void {
  text
    .split("\n")
    .filter((line) => line !== "")
    .forEach((line) => out(line));
}
