// The OpenAPI corpus check: every document in a directory is imported and built for all six languages in memory, then
// classified. It runs offline (the documents are files in the repository) and never throws for a document: whatever the
// importer or a generator does with one, the result is an entry in the report.
//
//   buildable    imports, builds in all six languages, and every construct was carried over
//   lossy        imports and builds, but some constructs were left out or approximated (each one is a diagnostic)
//   unsupported  cannot be imported or does not build; the entry names the error and how to reproduce it

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { extract } from "@sdkloom/core";
import { importOpenApi } from "@sdkloom/openapi";
import { buildInMemory } from "./build.ts";
import { messageOf } from "./commands/build.ts";
import { CONFIG_FILE, loadProject } from "./project.ts";
import { INIT_TARGETS, templateFiles } from "./templates.ts";

export type CorpusStatus = "buildable" | "lossy" | "unsupported";

export interface CorpusEntry {
  /** The file name without its extension. */
  readonly name: string;
  readonly status: CorpusStatus;
  /** Operations and types the definition covers (absent for an unsupported document). */
  readonly operations?: number;
  readonly models?: number;
  /** How many diagnostics of each code, and whether the code is lossy. */
  readonly diagnostics: readonly { readonly code: string; readonly count: number; readonly lossy: boolean }[];
  /** For an unsupported document: what went wrong, and what reproduces it. */
  readonly unsupported?: { readonly error: string; readonly reproduce: string };
}

export interface CorpusReport {
  readonly entries: readonly CorpusEntry[];
  readonly counts: Readonly<Record<CorpusStatus, number>>;
}

/** Scratch projects live inside the repository (git-ignored), where @sdkloom/core resolves. */
const SCRATCH_ROOT = join(import.meta.dirname, "..", "..", "..", ".tmp");

const DOCUMENT_EXTENSIONS: readonly string[] = [".json", ".yaml", ".yml"];

const unsupported = (name: string, file: string, error: string): CorpusEntry => ({ name, status: "unsupported", diagnostics: [], unsupported: { error, reproduce: `sdkloom import openapi ${file}` } });

/** Imports one document and builds every language in memory; the entry says what came of it. */
export async function classifyDocument(file: string, scratch: string): Promise<CorpusEntry> {
  const name = basename(file, extname(file));
  const shown = basename(file);
  let document: unknown;
  try {
    document = JSON.parse(readFileSync(file, "utf8"));
  } catch (error: unknown) {
    return unsupported(name, shown, `not JSON: ${messageOf(error)}${/\.ya?ml$/i.test(file) ? " (YAML is not supported yet; convert it to JSON)" : ""}`);
  }
  let imported: ReturnType<typeof importOpenApi>;
  try {
    imported = importOpenApi(document);
  } catch (error: unknown) {
    return unsupported(name, shown, messageOf(error));
  }
  const dir = join(scratch, name);
  mkdirSync(join(dir, "sdk"), { recursive: true });
  for (const [path, text] of templateFiles({ targets: INIT_TARGETS, empty: true })) {
    if (path === CONFIG_FILE) writeFileSync(join(dir, path), text);
  }
  writeFileSync(join(dir, "sdk", "index.ts"), imported.source);
  let counts: { readonly operations: number; readonly models: number };
  try {
    const project = await loadProject(dir);
    const { ir } = extract(project.definition);
    counts = { operations: ir.operations.length, models: ir.types.length };
    buildInMemory(project);
  } catch (error: unknown) {
    return unsupported(name, shown, `the imported definition does not build: ${messageOf(error)}`);
  }
  const byCode = new Map<string, { count: number; lossy: boolean }>();
  for (const diagnostic of imported.diagnostics) {
    const seen = byCode.get(diagnostic.code) ?? { count: 0, lossy: diagnostic.lossy };
    byCode.set(diagnostic.code, { count: seen.count + 1, lossy: seen.lossy });
  }
  const diagnostics = [...byCode.entries()].map(([code, entry]) => ({ code, count: entry.count, lossy: entry.lossy })).sort((a, b) => a.code.localeCompare(b.code));
  return { name, status: diagnostics.some((entry) => entry.lossy) ? "lossy" : "buildable", ...counts, diagnostics };
}

/** Classifies every OpenAPI document (.json, .yaml, .yml) in a directory, in name order. */
export async function runCorpus(dir: string): Promise<CorpusReport> {
  const files = readdirSync(dir)
    .filter((file) => DOCUMENT_EXTENSIONS.includes(extname(file).toLowerCase()))
    .sort();
  mkdirSync(SCRATCH_ROOT, { recursive: true });
  const scratch = mkdtempSync(join(SCRATCH_ROOT, "corpus-"));
  try {
    const entries: CorpusEntry[] = [];
    for (const file of files) entries.push(await classifyDocument(join(dir, file), scratch));
    const counts: Record<CorpusStatus, number> = { buildable: 0, lossy: 0, unsupported: 0 };
    entries.forEach((entry) => (counts[entry.status] += 1));
    return { entries, counts };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** The report as text: one line per document, its diagnostics by code, and a total. */
export function renderCorpus(report: CorpusReport): string {
  const lines = report.entries.flatMap((entry) => {
    const size = entry.operations === undefined ? "" : ` (${entry.operations} operations, ${entry.models ?? 0} types)`;
    const head = `${entry.status.padEnd(11)} ${entry.name}${size}`;
    const detail = entry.unsupported === undefined ? entry.diagnostics.map((item) => `    ${item.lossy ? "lossy" : "note "} ${item.code} ×${item.count}`) : [`    ${entry.unsupported.error}`, `    reproduce: ${entry.unsupported.reproduce}`];
    return [head, ...detail];
  });
  const { buildable, lossy, unsupported: no } = report.counts;
  return `${lines.join("\n")}\n\n${report.entries.length} documents: ${buildable} buildable, ${lossy} lossy, ${no} unsupported\n`;
}

/** What a manifest ({ "<name>": "<status>" }) expects against what the corpus gave; empty when they agree. */
export function compareWithManifest(report: CorpusReport, manifest: Readonly<Record<string, string>>): readonly string[] {
  const found = new Map(report.entries.map((entry) => [entry.name, entry.status] as const));
  return [
    ...[...found].filter(([name, status]) => manifest[name] !== status).map(([name, status]) => `${name}: expected ${manifest[name] ?? "an entry in the manifest"}, got ${status}`),
    ...Object.keys(manifest).filter((name) => !found.has(name)).map((name) => `${name}: in the manifest but not in the corpus`),
  ];
}
