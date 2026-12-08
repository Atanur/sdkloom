// sdkloom import openapi <file.json> [--out sdk/index.ts] [--overlay <file>] [--tags <list>] [--operations <list>] [--models <list>]
//   [--strict] [--json] [--diagnostics <file>] [--checklist <file>] [--dry-run] [--force]
// An OpenAPI 3.0/3.1 document as an sdkloom definition. The overlay (your renames, docs and exclusions) lives in a file of
// its own, so importing a newer document again with the same overlay keeps them.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { blocking, checklist, DIAGNOSTICS_SCHEMA_VERSION, importOpenApi, OpenApiError, type Diagnostic, type ImportOptions, type ImportResult } from "@sdkloom/openapi";
import { buildInMemory } from "../build.ts";
import type { Io } from "../io.ts";
import { CONFIG_FILE, loadProject } from "../project.ts";
import { DEFINITION } from "../templates.ts";
import { messageOf } from "./build.ts";

const DEFAULT_OUT = join("sdk", "index.ts");

export const IMPORT_USAGE = "usage: sdkloom import openapi <file.json> [--out sdk/index.ts] [--overlay <file>] [--tags <list>] [--operations <list>] [--models <list>] [--strict] [--json] [--diagnostics <file>] [--checklist <file>] [--dry-run] [--force]";

export type OpenApiFile = { readonly ok: true; readonly document: unknown } | { readonly ok: false; readonly message: string };

/** An OpenAPI document read from `file` (relative to `cwd`) as JSON; the failure says what was wrong with the file. */
export function readOpenApiFile(file: string, cwd: string): OpenApiFile {
  try {
    return { ok: true, document: JSON.parse(readFileSync(resolve(cwd, file), "utf8")) };
  } catch (error: unknown) {
    return { ok: false, message: `could not read ${file} as JSON: ${error instanceof Error ? error.message : String(error)}${/\.ya?ml$/i.test(file) ? " (YAML is not supported yet; convert it to JSON)" : ""}` };
  }
}

/** The flags that decide what an import keeps and changes; the same for `import openapi` and `contract --openapi`. */
export interface ImportFlags {
  readonly overlay?: string | undefined;
  readonly tags?: string | undefined;
  readonly operations?: string | undefined;
  readonly models?: string | undefined;
}

export type ImportFlagsResult = { readonly ok: true; readonly options: ImportOptions } | { readonly ok: false; readonly message: string };

const names = (text: string | undefined): readonly string[] =>
  text === undefined
    ? []
    : text
        .split(",")
        .map((name) => name.trim())
        .filter((name) => name !== "");

/** The overlay file (JSON) and the selection flags as importer options. */
export function importOptionsFrom(flags: ImportFlags, cwd: string): ImportFlagsResult {
  const select = { tags: names(flags.tags), operations: names(flags.operations), models: names(flags.models) };
  if (flags.overlay === undefined) return { ok: true, options: { select } };
  try {
    return { ok: true, options: { select, overlay: JSON.parse(readFileSync(resolve(cwd, flags.overlay), "utf8")) as unknown } };
  } catch (error: unknown) {
    return { ok: false, message: `could not read the overlay ${flags.overlay} as JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
}

export interface ImportCommandOptions extends ImportFlags {
  readonly out?: string | undefined;
  /** Fail, and write nothing, when the document has constructs the definition omits or approximates. */
  readonly strict?: boolean;
  /** Print the report as JSON instead of text. */
  readonly json?: boolean;
  /** Write the report as JSON to this file. */
  readonly diagnostics?: string | undefined;
  /** Write a Markdown review checklist to this file. */
  readonly checklist?: string | undefined;
  /** Report only: write no definition. */
  readonly dryRun?: boolean;
  /** Replace a definition that already exists (the overlay is how your changes survive). */
  readonly force?: boolean;
}

function writeFile(cwd: string, file: string, text: string): void {
  const target = resolve(cwd, file);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
}

function report(file: string, imported: ImportResult, extra: { readonly strict: boolean; readonly ok: boolean; readonly written: boolean; readonly error?: string }): Record<string, unknown> {
  return {
    schemaVersion: DIAGNOSTICS_SCHEMA_VERSION,
    command: "import openapi",
    input: file,
    ok: extra.ok,
    strict: extra.strict,
    written: extra.written,
    summary: imported.summary,
    diagnostics: imported.diagnostics,
    ...(extra.error === undefined ? {} : { error: extra.error }),
  };
}

function summaryLine(imported: ImportResult): string | undefined {
  const { operations, models, overlayApplied } = imported.summary;
  const parts = [
    ...(operations.selected === operations.total ? [] : [`kept ${operations.selected} of ${operations.total} operations`, `declared ${models.declared} of ${models.total} schemas`]),
    ...(overlayApplied === 0 ? [] : [`applied ${overlayApplied} overlay entr${overlayApplied === 1 ? "y" : "ies"}`]),
  ];
  return parts.length === 0 ? undefined : `  ${parts.join(", ")}`;
}

/** The diagnostics grouped by code, in order of first appearance. */
function groupByCode(diagnostics: readonly Diagnostic[]): readonly (readonly Diagnostic[])[] {
  const groups = new Map<string, Diagnostic[]>();
  diagnostics.forEach((diagnostic) => (groups.get(diagnostic.code) ?? groups.set(diagnostic.code, []).get(diagnostic.code))?.push(diagnostic));
  return [...groups.values()];
}

/**
 * The warnings of an import as text, one line per kind (diagnostic code): the first of its kind in full and how many more
 * there are, so a large document does not print hundreds of near-identical lines. Lossy kinds come first, then the most frequent.
 */
export function summarizeDiagnostics(diagnostics: readonly Diagnostic[]): readonly string[] {
  const ordered = [...groupByCode(diagnostics)].sort((a, b) => Number(b[0]?.lossy) - Number(a[0]?.lossy) || b.length - a.length || (a[0]?.code ?? "").localeCompare(b[0]?.code ?? ""));
  const lines = ordered.map((group) => `  warning: ${group[0]?.message ?? ""}${group.length > 1 ? ` (and ${group.length - 1} more ${group[0]?.code ?? ""})` : ""}`);
  if (ordered.some((group) => group.length > 1)) {
    lines.push(`  ${diagnostics.length} warnings of ${ordered.length} kinds; --diagnostics <file> lists every one, --checklist <file> writes a review list`);
  }
  return lines;
}

function printText(io: Io, imported: ImportResult, first: string): void {
  io.out(first);
  const line = summaryLine(imported);
  if (line !== undefined) io.out(line);
  summarizeDiagnostics(imported.diagnostics).forEach((text) => io.out(text));
}

export async function importOpenApiCommand(file: string | undefined, options: ImportCommandOptions, io: Io): Promise<number> {
  if (file === undefined) {
    io.err(IMPORT_USAGE);
    return 2;
  }
  const out = options.out ?? DEFAULT_OUT;
  const target = resolve(io.cwd, out);
  // The sample `sdkloom init` wrote is replaced; anything else is the author's and is kept unless --force.
  const sample = existsSync(target) && readFileSync(target, "utf8") === DEFINITION;
  const exists = existsSync(target) && !sample;
  if (options.dryRun !== true && exists && options.force !== true) {
    io.err(`${out} already exists; not overwriting it (pass --force to replace it with a new import of the document, --out to write elsewhere, or --dry-run to only see the report)`);
    return 1;
  }
  const read = readOpenApiFile(file, io.cwd);
  if (!read.ok) {
    io.err(read.message);
    return 1;
  }
  const flags = importOptionsFrom(options, io.cwd);
  if (!flags.ok) {
    io.err(flags.message);
    return 1;
  }
  let imported: ImportResult;
  try {
    imported = importOpenApi(read.document, flags.options);
  } catch (error: unknown) {
    if (error instanceof OpenApiError) {
      io.err(error.message);
      return 1;
    }
    throw error;
  }
  const strict = options.strict === true;
  const open = strict ? blocking(imported.diagnostics) : [];
  if (options.checklist !== undefined) writeFile(io.cwd, options.checklist, checklist(file, imported.diagnostics));
  const json = options.json === true;
  // The printed report and the saved one are the same document, written once the outcome is known.
  const finish = (code: number, written: boolean, error?: string): number => {
    const text = JSON.stringify(report(file, imported, { strict, ok: code === 0, written, ...(error === undefined ? {} : { error }) }), null, 2);
    if (options.diagnostics !== undefined) writeFile(io.cwd, options.diagnostics, `${text}\n`);
    if (json) io.out(text);
    return code;
  };

  if (open.length > 0) {
    const lines = [
      `--strict: ${open.length} construct${open.length === 1 ? "" : "s"} could not be carried over exactly; nothing was written`,
      ...groupByCode(open).map((group) => `  ${group[0]?.code ?? ""} ${group[0]?.location ?? ""}: ${group[0]?.message ?? ""}${group.length > 1 ? ` (and ${group.length - 1} more ${group[0]?.code ?? ""})` : ""}`),
      '  fix them in the OpenAPI document, exclude them with an overlay, or accept them with the overlay\'s "acknowledge" list',
    ];
    lines.forEach((line) => io.err(line));
    return finish(1, false, lines[0] ?? "");
  }
  if (options.dryRun === true) {
    if (!json) printText(io, imported, `checked ${file}; nothing was written (--dry-run)`);
    return finish(0, false);
  }
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, imported.source);
  if (!json) printText(io, imported, sample ? `wrote ${out} (replaced the sample from sdkloom init)` : exists ? `wrote ${out} (replaced the previous import)` : `wrote ${out}`);
  if (existsSync(join(io.cwd, CONFIG_FILE))) {
    try {
      buildInMemory(await loadProject(io.cwd, io.config));
    } catch (error: unknown) {
      io.err(`the imported definition does not build: ${messageOf(error)}`);
      io.err("the file was written so you can fix the reported problems; nothing else was changed.");
      return finish(1, true, `the imported definition does not build: ${messageOf(error)}`);
    }
  }
  if (!json) io.out("Next: review the definition, then sdkloom build.");
  return finish(0, true);
}
