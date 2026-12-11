// sdkloom kit init <dir> [--language <name>] — copies kits/template into <dir> as the start of a community kit.
// sdkloom kit ready <dir> [--json] [--allowed-sources <file>] — how far a contributed kit is from a pull request: its layout, `kit check`, and, for
// a kit inside the sdkloom repository, every place kits/README.md says a new language must be wired into.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { checkKitLayout, type LayoutIssue } from "@sdkloom/kit";
import { KITS_DIR } from "../kits.ts";
import { listFiles, readJson, toPosix, type Io } from "../io.ts";
import { KIT_LANGUAGES, kitCheck } from "./kit-check.ts";

const TEMPLATE_DIR = join(KITS_DIR, "template");
const LANGUAGE_NAME = /^[a-z][a-z0-9]*$/;

export function kitInit(dirArg: string | undefined, language: string | undefined, io: Io): number {
  if (dirArg === undefined) {
    io.err("usage: sdkloom kit init <dir> [--language <name>]");
    return 2;
  }
  const dir = resolve(io.cwd, dirArg);
  const name = language ?? basename(dir);
  if (!LANGUAGE_NAME.test(name)) {
    io.err(`the kit's language must be one lower-case word (letters and digits), not "${name}"; pass --language`);
    return 2;
  }
  if (existsSync(dir) && listFiles(dir).length > 0) {
    io.err(`${toPosix(dirArg)} is not empty; a new kit starts in an empty directory`);
    return 1;
  }
  for (const path of listFiles(TEMPLATE_DIR)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), readFileSync(join(TEMPLATE_DIR, path), "utf8"));
  }
  const manifest = JSON.parse(readFileSync(join(dir, "kit.json"), "utf8")) as Record<string, string>;
  writeFileSync(join(dir, "kit.json"), `${JSON.stringify({ ...manifest, name, language: name }, null, 2)}\n`);
  io.out(`created ${toPosix(dirArg)} from kits/template (name and language: ${name})`);
  if (!KIT_LANGUAGES.includes(name)) io.out(`next: add ${name} to the language table of packages/cli/src/commands/kit-check.ts so kit check can read it`);
  io.out(`then replace src/ and tests/ with real blocks, and run sdkloom kit ready ${toPosix(dirArg)}`);
  return 0;
}

export interface ReadyItem {
  readonly item: string;
  readonly done: boolean;
  readonly detail?: string;
}

export interface KitReadiness {
  readonly kit: string;
  readonly language?: string;
  readonly ready: boolean;
  readonly layout: readonly LayoutIssue[];
  readonly checklist: readonly ReadyItem[];
}

function filesOf(dir: string): { path: string; text: string }[] {
  return listFiles(dir).map((path) => ({ path, text: readFileSync(join(dir, path), "utf8") }));
}

/** The places kits/README.md lists, for a kit at kits/<language> of a checkout of sdkloom. */
function wiring(repo: string, language: string): ReadyItem[] {
  const contains = (file: string, text: string): boolean => existsSync(join(repo, file)) && readFileSync(join(repo, file), "utf8").includes(text);
  return [
    { item: `kit check can read ${language} (packages/cli/src/commands/kit-check.ts)`, done: KIT_LANGUAGES.includes(language) },
    { item: `generator package packages/gen-${language}`, done: existsSync(join(repo, "packages", `gen-${language}`, "src", "index.ts")) },
    { item: `CLI language module packages/cli/src/languages/${language}.ts`, done: existsSync(join(repo, "packages", "cli", "src", "languages", `${language}.ts`)) },
    { item: `transpiler emitter packages/transpile/src/emit-${language}.ts`, done: existsSync(join(repo, "packages", "transpile", "src", `emit-${language}.ts`)) },
    { item: `"${language}" in the Language type (packages/cli/src/kits.ts)`, done: contains("packages/cli/src/kits.ts", `"${language}"`) },
    { item: `kit tests wired in scripts/kit-tests.ts`, done: contains("scripts/kit-tests.ts", language) },
  ];
}

export function kitReadiness(dir: string, display: string, allowedSources?: string): KitReadiness {
  const manifestJson = readJson(join(dir, "kit.json"), `${display}/kit.json`);
  const manifest = manifestJson.ok && typeof manifestJson.value === "object" && manifestJson.value !== null ? (manifestJson.value as Record<string, unknown>) : {};
  const name = typeof manifest["name"] === "string" ? manifest["name"] : undefined;
  const language = typeof manifest["language"] === "string" ? manifest["language"] : undefined;
  const template = resolve(dir) === resolve(TEMPLATE_DIR);
  const layout = checkKitLayout({ ...(name === undefined ? {} : { name }), files: filesOf(dir), template });
  const lines: string[] = [];
  const checked = existsSync(join(dir, "kit.json")) && kitCheck(dir, allowedSources, { cwd: dir, out: (line) => lines.push(line), err: (line) => lines.push(line) }) === 0;
  const inRepo = resolve(dir, "..") === resolve(KITS_DIR) && language !== undefined && !template;
  const checklist: ReadyItem[] = [
    { item: "layout: kit.json, versions.json, blocks in src/, tests in tests/, no template leftovers", done: layout.length === 0 },
    { item: "sdkloom kit check passes", done: checked, ...(checked ? {} : { detail: lines.at(-1) ?? "kit check did not run" }) },
    ...(inRepo ? wiring(resolve(KITS_DIR, ".."), language) : []),
  ];
  return { kit: display, ...(language === undefined ? {} : { language }), ready: checklist.every((entry) => entry.done), layout, checklist };
}

export function kitReady(dirArg: string | undefined, json: boolean, io: Io, allowedSources?: string): number {
  if (dirArg === undefined) {
    io.err("usage: sdkloom kit ready <dir> [--json]");
    return 2;
  }
  const report = kitReadiness(resolve(io.cwd, dirArg), toPosix(dirArg).replace(/\/+$/, ""), allowedSources === undefined ? undefined : resolve(io.cwd, allowedSources));
  if (json) io.out(JSON.stringify({ command: "kit ready", ...report }, null, 2));
  else {
    report.checklist.forEach((entry) => io.out(`${entry.done ? "✓" : "✗"} ${entry.item}${entry.detail === undefined ? "" : ` (${entry.detail})`}`));
    report.layout.forEach((issue) => io.out(`  ${issue.file} ${issue.code} ${issue.message}`));
    io.out(report.ready ? `kit ${report.kit} is ready for a pull request; run npm run verify` : `kit ${report.kit} is not ready yet; see kits/README.md`);
  }
  return report.ready ? 0 : 1;
}
