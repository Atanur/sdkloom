// sdkloom import openapi <file.json> [--out sdk/index.ts]: an OpenAPI 3.0/3.1 document as an sdkloom definition.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { importOpenApi, OpenApiError } from "@sdkloom/openapi";
import type { Io } from "../io.ts";
import { DEFINITION } from "../templates.ts";

const DEFAULT_OUT = join("sdk", "index.ts");

export function importOpenApiCommand(file: string | undefined, out: string | undefined, io: Io): number {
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
  let document: unknown;
  try {
    document = JSON.parse(readFileSync(resolve(io.cwd, file), "utf8"));
  } catch (error: unknown) {
    io.err(`could not read ${file} as JSON: ${error instanceof Error ? error.message : String(error)}${/\.ya?ml$/i.test(file) ? " (YAML is not supported yet; convert it to JSON)" : ""}`);
    return 1;
  }
  try {
    const { source, warnings } = importOpenApi(document);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, source, { flag: sample ? "w" : "wx" });
    io.out(sample ? `wrote ${out ?? DEFAULT_OUT} (replaced the sample from sdkloom init)` : `wrote ${out ?? DEFAULT_OUT}`);
    warnings.forEach((warning) => io.out(`  warning: ${warning}`));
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
