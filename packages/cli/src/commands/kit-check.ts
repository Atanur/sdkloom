// sdkloom kit check <dir> [--allowed-sources <file>]

import { existsSync, readFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { checkKit, checkVersionPolicy, parseBlocks, verifySources, type Block, type Fetcher, type KitManifest, type ParseError, type SourceCheck } from "@sdkloom/kit";
import { compareText, listFiles, plural, readJson, summary, toPosix, type Io } from "../io.ts";

interface LanguageSyntax {
  readonly commentPrefix: string;
  /** Only files with these extensions are read as kit sources. */
  readonly extensions: readonly string[];
}

const LANGUAGES: Readonly<Record<string, LanguageSyntax>> = {
  python: { commentPrefix: "#", extensions: [".py"] },
  ruby: { commentPrefix: "#", extensions: [".rb"] },
  typescript: { commentPrefix: "//", extensions: [".ts", ".mts", ".cts"] },
  javascript: { commentPrefix: "//", extensions: [".js", ".mjs", ".cjs"] },
  java: { commentPrefix: "//", extensions: [".java"] },
  kotlin: { commentPrefix: "//", extensions: [".kt"] },
  csharp: { commentPrefix: "//", extensions: [".cs"] },
  go: { commentPrefix: "//", extensions: [".go"] },
  rust: { commentPrefix: "//", extensions: [".rs"] },
  swift: { commentPrefix: "//", extensions: [".swift"] },
};

/** The languages `kit check` can read (comment syntax and file extensions); a new language adds itself above. */
export const KIT_LANGUAGES: readonly string[] = Object.keys(LANGUAGES);

const MANIFEST_FIELDS = ["name", "language", "version", "supports"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readManifest(dir: string, display: string, io: Io): KitManifest | null {
  const result = readJson(join(dir, "kit.json"), `${display}/kit.json`);
  if (!result.ok) {
    io.err(result.message);
    return null;
  }
  const value = result.value;
  if (!isRecord(value) || MANIFEST_FIELDS.some((field) => typeof value[field] !== "string")) {
    io.err(`${display}/kit.json: must have string fields ${MANIFEST_FIELDS.join(", ")}`);
    return null;
  }
  return { name: String(value["name"]), language: String(value["language"]), version: String(value["version"]), supports: String(value["supports"]) };
}

function readAllowedSources(path: string, display: string, io: Io): readonly string[] | null {
  const result = readJson(path, display);
  if (!result.ok) {
    io.err(result.message);
    return null;
  }
  const sources = isRecord(result.value) ? result.value["sources"] : undefined;
  if (!Array.isArray(sources) || !sources.every((entry): entry is string => typeof entry === "string")) {
    io.err(`${display}: must have a "sources" list of strings`);
    return null;
  }
  return sources;
}

export function parseKitSources(dir: string, syntax: LanguageSyntax): { blocks: Block[]; errors: ParseError[] } {
  const results = listFiles(join(dir, "src"))
    .filter((path) => syntax.extensions.includes(extname(path)))
    .map((path) => parseBlocks(readFileSync(join(dir, "src", path), "utf8").replace(/\r\n/g, "\n"), { commentPrefix: syntax.commentPrefix, file: `src/${path}` }));
  return { blocks: results.flatMap((result) => [...result.blocks]), errors: results.flatMap((result) => [...result.errors]) };
}

function versionIssues(dir: string): string[] {
  const path = join(dir, "versions.json");
  if (!existsSync(path)) return [];
  const result = readJson(path, "versions.json");
  if (!result.ok) return [`versions.json VERSIONS ${result.message}`];
  return checkVersionPolicy(result.value).map((message) => `versions.json VERSIONS ${message}`);
}

export function kitCheck(dirArg: string | undefined, allowedSourcesArg: string | undefined, io: Io): number {
  if (dirArg === undefined) {
    io.err("kit check: missing <dir>");
    return 2;
  }
  const dir = resolve(io.cwd, dirArg);
  const display = toPosix(dirArg).replace(/\/+$/, "");

  const manifest = readManifest(dir, display, io);
  if (manifest === null) return 1;
  const syntax = LANGUAGES[manifest.language];
  if (syntax === undefined) {
    io.err(`${display}/kit.json: unsupported language ${manifest.language}`);
    return 1;
  }

  const allowedPath = allowedSourcesArg === undefined ? join(dir, "..", "allowed-sources.json") : resolve(io.cwd, allowedSourcesArg);
  const allowedDisplay = allowedSourcesArg ?? `${display}/../allowed-sources.json`;
  const allowedSources = readAllowedSources(allowedPath, allowedDisplay, io);
  if (allowedSources === null) return 1;

  const { blocks, errors } = parseKitSources(dir, syntax);
  const issues = checkKit(manifest, blocks, {
    allowedSources,
    testExists: (ref) => existsSync(join(dir, ref.split("::")[0] ?? "")),
    manifestFile: "kit.json",
  });

  const lines = [
    ...[...errors].sort((a, b) => compareText(a.file, b.file) || a.line - b.line).map((error) => `${error.file}:${error.line} PARSE ${error.message}`),
    ...issues.map((issue) => `${issue.file}:${issue.line} ${issue.code} ${issue.message}`),
    ...versionIssues(dir),
  ];
  lines.forEach((line) => io.out(line));
  io.out(summary(`kit ${manifest.name}: ${plural(blocks.length, "block")}`, lines.length));
  return lines.length === 0 ? 0 : 1;
}

/** sdkloom kit sources <dir> [--verify]: lists every cited page, or fetches them and checks every quote word for word. */
export async function kitSources(dirArg: string | undefined, verify: boolean, io: Io, fetcher: Fetcher = fetchText): Promise<number> {
  if (dirArg === undefined) {
    io.err("kit sources: missing <dir>");
    return 2;
  }
  const dir = resolve(io.cwd, dirArg);
  const display = toPosix(dirArg).replace(/\/+$/, "");
  const manifest = readManifest(dir, display, io);
  if (manifest === null) return 1;
  const syntax = LANGUAGES[manifest.language];
  if (syntax === undefined) {
    io.err(`${display}/kit.json: unsupported language ${manifest.language}`);
    return 1;
  }
  const { blocks } = parseKitSources(dir, syntax);
  if (!verify) {
    [...new Set(blocks.flatMap((block) => block.sources.map((source) => source.url)))].sort().forEach((url) => io.out(url));
    return 0;
  }
  const results = await verifySources(blocks, fetcher);
  results.filter((result) => result.status !== "found").forEach((result) => io.out(`${result.block} [${result.index}] ${result.status}: ${result.url}${result.detail === undefined ? "" : ` (${result.detail})`}`));
  const count = (status: SourceCheck["status"]): number => results.filter((result) => result.status === status).length;
  io.out(`kit ${manifest.name}: ${count("found")} quotes found, ${count("missing")} missing, ${count("unreachable")} unreachable`);
  return count("missing") + count("unreachable") === 0 ? 0 : 1;
}

async function fetchText(url: string): Promise<string> {
  const response = await fetch(url);
  if (response.status < 200 || response.status > 299) throw new Error(`HTTP ${response.status}`);
  return new TextDecoder().decode(new Uint8Array(await response.arrayBuffer()));
}
