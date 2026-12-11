// sdkloom init — creates a small working SDK project in the current directory.
// `--targets a,b` writes exactly those targets (with placeholder names and a publish block); `--empty` skips the sample scenario and test.
// The --targets flag was first parsed by @zeitounli in #8.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Io } from "../io.ts";
import { CONFIG_FILE } from "../project.ts";
import { INIT_TARGETS, KEPT_IF_PRESENT, templateFiles, type InitTarget } from "../templates.ts";
import { logicTemplateFiles } from "../templates-logic.ts";

const EXIT_USAGE = 2;

const isInitTarget = (name: string): name is InitTarget => (INIT_TARGETS as readonly string[]).includes(name);

export type ParsedTargets = { readonly ok: true; readonly targets: readonly InitTarget[] } | { readonly ok: false; readonly message: string };

/** Splits "a, b,a" into unique, trimmed, valid target names in the order given. */
export function parseTargets(text: string): ParsedTargets {
  const names = [...new Set(text.split(",").map((name) => name.trim()).filter((name) => name !== ""))];
  const valid = INIT_TARGETS.join(", ");
  if (names.length === 0) return { ok: false, message: `--targets needs at least one of: ${valid}` };
  const unknown = names.filter((name) => !isInitTarget(name));
  if (unknown.length > 0) return { ok: false, message: `unknown targets: ${unknown.join(", ")}; valid targets: ${valid}` };
  return { ok: true, targets: names.filter(isInitTarget) };
}

export function initCommand(io: Io, targets?: string, empty = false, logicOnly = false): number {
  const parsed = targets === undefined ? undefined : parseTargets(targets);
  if (parsed !== undefined && !parsed.ok) {
    io.err(parsed.message);
    return EXIT_USAGE;
  }
  if (existsSync(join(io.cwd, CONFIG_FILE))) {
    io.err(`${io.cwd} already contains ${CONFIG_FILE}`);
    return 1;
  }
  if (logicOnly && parsed !== undefined) {
    io.err("--logic-only starts with the TypeScript target; add more targets to sdkloom.config.ts afterwards");
    return EXIT_USAGE;
  }
  const all = logicOnly ? logicTemplateFiles(empty) : templateFiles({ targets: parsed?.ok === true ? parsed.targets : undefined, empty });
  const kept = all.filter(([path]) => KEPT_IF_PRESENT.includes(path) && existsSync(join(io.cwd, path))).map(([path]) => path);
  const files = all.filter(([path]) => !kept.includes(path));
  const existing = files.find(([path]) => existsSync(join(io.cwd, path)));
  if (existing !== undefined) {
    io.err(`${existing[0]} already exists; not overwriting it`);
    return 1;
  }

  for (const [path, text] of files) {
    mkdirSync(dirname(join(io.cwd, path)), { recursive: true });
    writeFileSync(join(io.cwd, path), text);
  }

  io.out(logicOnly ? "created a logic-only package project (pure functions and models, no HTTP operations):" : "created a petstore SDK project:");
  files.forEach(([path]) => io.out(`  ${path}`));
  kept.forEach((path) => io.out(`kept your ${path}`));
  if (parsed?.ok === true) io.out(`targets: ${parsed.targets.join(", ")}`);
  io.out(empty ? "next: replace sdk/index.ts with your API, then sdkloom build" : "next: sdkloom build, then sdkloom test");
  return 0;
}
