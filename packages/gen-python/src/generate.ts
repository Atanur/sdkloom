// Generates the Python SDK as an in-memory file tree.

import { createFileTree, sha256, type FileTree, type LockBlockInput } from "@sdkloom/codegen";
import type { Ir } from "@sdkloom/ir";
import { parseBlocks, type Block } from "@sdkloom/kit";
import { clientName, emitClient } from "./emit-client.ts";
import { emitErrors, emitModels, errorClass, python } from "./emit-models.ts";
import { emitTesting } from "./emit-testing.ts";
import { comment, snake, str } from "./names.ts";

export interface PythonKit {
  readonly name: string;
  readonly version: string;
  readonly supports: string;
  /** Files of the kit's runtime package, e.g. { path: "http.py", text }. */
  readonly files: readonly { readonly path: string; readonly text: string }[];
}

export interface PythonInput {
  readonly ir: Ir;
  readonly kit: PythonKit;
  /** Distribution name, e.g. "acme-payments". */
  readonly packageName: string;
  /** Import name, e.g. "acme_payments". */
  readonly module: string;
  readonly version: string;
  readonly sdkloomVersion: string;
  readonly source: string;
  /** Text of custom/python/middleware.py: native implementations until middleware is transpiled. */
  readonly middleware?: string;
}

export interface PythonOutput {
  readonly files: FileTree;
  readonly trace: ReadonlyMap<string, readonly string[]>;
  readonly blocks: readonly LockBlockInput[];
}

const TAG_LINE = /^\s*#\s*@([a-z][a-z-]*)\b/;

function blockDoc(block: Block, kit: PythonKit): string[] {
  return [
    block.summary ?? "",
    "",
    `Supported versions: Python ${block.versions ?? kit.supports}`,
    "Sources:",
    ...block.sources.flatMap((source) => [`  [${source.index}] ${source.url}`, ...block.quotes.filter((quote) => quote.index === source.index).map((quote) => `      "${quote.text}"`)]),
    `  Retrieved: ${block.retrieved ?? "unknown"}`,
    `Provenance: block ${block.id} · kit ${kit.name} ${kit.version} · sha256:${sha256(block.code).slice(0, 12)}`,
  ];
}

function vendor(file: { readonly path: string; readonly text: string }, kit: PythonKit, header: string): { text: string; blocks: readonly Block[] } {
  const parsed = parseBlocks(file.text, { commentPrefix: "#", file: file.path });
  if (parsed.errors.length > 0) throw new Error(`kit file ${file.path} is invalid: ${parsed.errors.map((error) => error.message).join("; ")}`);
  const writer = python().line(header);
  let index = 0;
  let inMetadata = false;
  for (const line of file.text.split("\n")) {
    const tag = TAG_LINE.exec(line)?.[1];
    if (tag === "block") {
      const block = parsed.blocks[index];
      index += 1;
      inMetadata = true;
      if (block !== undefined) comment(writer, blockDoc(block, kit));
      continue;
    }
    if (tag === "end" || (inMetadata && tag !== undefined)) continue;
    inMetadata = false;
    writer.line(line);
  }
  return { text: writer.toString(), blocks: parsed.blocks };
}

function emitMiddleware(ir: Ir, source: string | undefined, header: string): string {
  for (const middleware of ir.middlewares) {
    const name = snake(middleware.name);
    if (source === undefined || !new RegExp(`^def ${name}\\(`, "m").test(source)) {
      throw new Error(`middleware ${middleware.name} has no Python implementation: add def ${name}(request, call_next, ctx) to custom/python/middleware.py (until middleware is transpiled automatically)`);
    }
  }
  return `${python().line(header).line("# Copied from custom/python/middleware.py.").line().toString()}${source ?? ""}`;
}

function emitInit(ir: Ir, header: string): string {
  const errors = [...new Set(ir.operations.flatMap((operation) => operation.errors.map((error) => errorClass(error.name))))].sort();
  const models = ir.types.flatMap((named) => (named.type.kind === "union" ? [`Unknown${named.name}`, named.name] : [named.name]));
  const names = [clientName(ir), "SERVERS", ...errors, ...models, "ApiError", "TransportError", "DecodeError", "UNSET", "CallOptions", "MiddlewareEntry", "RawResult", "entry", "HttpRequest", "HttpResponse"];
  const writer = python().line(header);
  writer.line(`from .client import ${clientName(ir)}, SERVERS`);
  if (errors.length > 0) writer.line(`from .errors import ${errors.join(", ")}`);
  if (models.length > 0) writer.line(`from .models import ${models.join(", ")}`);
  writer.line("from ._runtime.errors import ApiError, TransportError");
  writer.line("from ._runtime.models import UNSET, DecodeError");
  writer.line("from ._runtime.client import CallOptions, MiddlewareEntry, RawResult, entry");
  writer.line("from ._runtime.http import HttpRequest, HttpResponse").line();
  writer.line(`__all__ = [${names.map(str).join(", ")}]`);
  return writer.toString();
}

function emitPyproject(input: PythonInput): string {
  return python()
    .line("[project]")
    .line(`name = ${str(input.packageName)}`)
    .line(`version = ${str(input.version)}`)
    .line(`description = ${str(input.ir.doc ?? input.ir.name)}`)
    .line('readme = "README.md"')
    .line(`requires-python = ${str(input.kit.supports)}`)
    .line("dependencies = []")
    .toString();
}

function emitReadme(input: PythonInput): string {
  const client = clientName(input.ir);
  return python()
    .line(`# ${input.packageName}`)
    .line()
    .line(input.ir.doc ?? "")
    .line()
    .line(`> Generated by sdkloom ${input.sdkloomVersion} from \`${input.source}\`. Do not edit by hand: run \`sdkloom build\`.`)
    .line()
    .line("```python")
    .line(`from ${input.module} import ${client}`)
    .line()
    .line(`client = ${client}(...)`)
    .line("```")
    .line()
    .line(`Standard library only. Python ${input.kit.supports}. Test helpers: \`from ${input.module}.testing import mock_client, examples\`.`)
    .toString();
}

export function generatePython(input: PythonInput): PythonOutput {
  const { ir } = input;
  const header = `# Generated by sdkloom ${input.sdkloomVersion} from ${input.source}. Do not edit: run \`sdkloom build\` to regenerate.`;
  const files: [string, string][] = [];
  const trace = new Map<string, readonly string[]>();
  const add = (path: string, text: string, from: readonly string[]): void => {
    files.push([`${path.startsWith("/") ? path.slice(1) : path}`, text]);
    trace.set(path, from);
  };
  const operations = ir.operations.map((operation) => `ir:operations.${operation.name}`);
  const types = ir.types.map((named) => `ir:types.${named.name}`);

  const blocks: LockBlockInput[] = [];
  for (const file of [...input.kit.files].sort((a, b) => (a.path < b.path ? -1 : 1))) {
    const vendored = vendor(file, input.kit, header);
    add(`${input.module}/_runtime/${file.path}`, vendored.text, vendored.blocks.map((block) => `block:${block.id}`));
    vendored.blocks.forEach((block) => blocks.push({ id: block.id, versions: block.versions ?? "*", code: block.code }));
  }
  add(`${input.module}/models.py`, emitModels(ir, header), types);
  add(`${input.module}/errors.py`, emitErrors(ir, header), operations);
  add(`${input.module}/middleware.py`, emitMiddleware(ir, input.middleware, header), ir.middlewares.map((entry) => `middleware:${entry.name}`));
  add(`${input.module}/client.py`, emitClient(ir, header), ["ir:servers", ...operations]);
  add(`${input.module}/testing.py`, emitTesting(ir, header), [...types, ...operations]);
  add(`${input.module}/__init__.py`, emitInit(ir, header), ["ir"]);
  add(`${input.module}/py.typed`, "", ["config"]);
  add("pyproject.toml", emitPyproject(input), ["config"]);
  add("README.md", emitReadme(input), ["config", "ir"]);
  return { files: createFileTree(files), trace, blocks };
}
