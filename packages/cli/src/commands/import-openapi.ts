// sdkloom import openapi <file.json> [--out sdk/index.ts]: an OpenAPI 3.0/3.1 document as an sdkloom definition.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { importOpenApi, OpenApiError } from "@sdkloom/openapi";
import { buildInMemory } from "../build.ts";
import type { Io } from "../io.ts";
import { CONFIG_FILE, loadProject } from "../project.ts";
import { DEFINITION } from "../templates.ts";
import { messageOf } from "./build.ts";

const DEFAULT_OUT = join("sdk", "index.ts");

export type OpenApiFile = { readonly ok: true; readonly document: unknown } | { readonly ok: false; readonly message: string };

/** An OpenAPI document read from `file` (relative to `cwd`) as JSON; the failure says what was wrong with the file. */
export function readOpenApiFile(file: string, cwd: string): OpenApiFile {
  try {
    return { ok: true, document: JSON.parse(readFileSync(resolve(cwd, file), "utf8")) };
  } catch (error: unknown) {
    return { ok: false, message: `could not read ${file} as JSON: ${error instanceof Error ? error.message : String(error)}${/\.ya?ml$/i.test(file) ? " (YAML is not supported yet; convert it to JSON)" : ""}` };
  }
}

export async function importOpenApiCommand(file: string | undefined, out: string | undefined, io: Io): Promise<number> {
  if (file === undefined) {
    io.err("usage: sdkloom import openapi <file.json> [--out sdk/index.ts]");
    return 2;
  }
  const target = resolve(io.cwd, out ?? DEFAULT_OUT);
  // The sample `sdkloom init` wrote is replaced; anything else is the author's and is kept.
  const sample = existsSync(target) && readFileSync(target, "utf8") === DEFINITION;
  if (existsSync(target) && !sample) {
    io.err(`${out ?? DEFAULT_OUT} already exists; not overwriting it (pass --out to write elsewhere)`);
    return 1;
  }
  const read = readOpenApiFile(file, io.cwd);
  if (!read.ok) {
    io.err(read.message);
    return 1;
  }
  const document = read.document;
  try {
    const { source, warnings } = importOpenApi(document);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, source, { flag: sample ? "w" : "wx" });
    io.out(sample ? `wrote ${out ?? DEFAULT_OUT} (replaced the sample from sdkloom init)` : `wrote ${out ?? DEFAULT_OUT}`);
    warnings.forEach((warning) => io.out(`  warning: ${warning}`));
    if (existsSync(join(io.cwd, CONFIG_FILE))) {
      try {
        buildInMemory(await loadProject(io.cwd));
      } catch (error: unknown) {
        io.err(`the imported definition does not build: ${messageOf(error)}`);
        io.err("the file was written so you can fix the reported problems; nothing else was changed.");
        return 1;
      }
    }
    io.out("Next: review the definition, then sdkloom build.");
    return 0;
  } catch (error: unknown) {
    if (error instanceof OpenApiError) {
      io.err(error.message);
      return 1;
    }
    throw error;
  }
}
