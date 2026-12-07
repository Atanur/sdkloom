// sdkloom contract --openapi <file.json>: the drift check. The OpenAPI document (with the same overlay and selection as
// `import openapi`) becomes a definition in a throw-away project, and the contract check runs that definition against the
// live API: answers that do not decode, and fields the API sends that the document does not describe, are drift.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { importOpenApi, OpenApiError } from "@sdkloom/openapi";
import { templateFiles } from "../templates.ts";
import { CONFIG_FILE } from "../project.ts";
import { importOptionsFrom, readOpenApiFile, type ImportFlags } from "./import-openapi.ts";

export type OpenApiProject = { readonly ok: true; readonly dir: string; readonly cleanup: () => void } | { readonly ok: false; readonly message: string };

/** A scratch project (TypeScript target only) whose definition is the imported document; `cleanup` removes it. */
export function openApiProject(file: string, flags: ImportFlags, cwd: string): OpenApiProject {
  const read = readOpenApiFile(file, cwd);
  if (!read.ok) return read;
  const options = importOptionsFrom(flags, cwd);
  if (!options.ok) return options;
  let source: string;
  try {
    source = importOpenApi(read.document, options.options).source;
  } catch (error: unknown) {
    if (error instanceof OpenApiError) return { ok: false, message: error.message };
    throw error;
  }
  const dir = mkdtempSync(join(tmpdir(), "sdkloom-drift-"));
  for (const [path, text] of templateFiles({ targets: ["typescript"], empty: true })) {
    if (path !== CONFIG_FILE && path !== "sdk/index.ts") continue;
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), path === CONFIG_FILE ? text : source);
  }
  return { ok: true, dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
