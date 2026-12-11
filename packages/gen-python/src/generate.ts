// Generates the Python SDK as an in-memory file tree.

import { emitWebhooks, webhookFunction } from "./emit-webhooks.ts";
import { createFileTree, sha256, splitLines, type FileTree, type LockBlockInput } from "@sdkloom/codegen";
import type { Ir } from "@sdkloom/ir";
import { parseBlocks, type Block } from "@sdkloom/kit";
import { PYTHON_HELPERS, pythonName, transpileLogic, transpileMiddleware, TranspileError } from "@sdkloom/transpile";
import { asyncClientName, clientName, emitClient } from "./emit-client.ts";
import { emitErrors, emitModels, errorClass, python } from "./emit-models.ts";
import { emitReadme } from "./emit-readme.ts";
import { emitTesting } from "./emit-testing.ts";
import { comment, docstring, snake, str } from "./names.ts";
import { preamble, PY3, type PythonStyle } from "./style.ts";

export interface PythonKit {
  readonly name: string;
  readonly version: string;
  readonly supports: string;
  /** Files of the kit's runtime package, e.g. { path: "http.py", text }. */
  readonly files: readonly { readonly path: string; readonly text: string }[];
  /** "py27" writes code that also runs on Python 2.7: no annotations, no dataclasses, no keyword-only parameters. */
  readonly syntax?: "py3" | "py27";
}

/** ">=2.7 <3" → ">=2.7, <3", the form requires-python and Requires-Python take (PEP 440). */
export function pep440(range: string): string {
  return range.trim().split(/\s+/).join(", ");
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
  /** Middleware name → TypeScript source (Function.prototype.toString), transpiled to Python. */
  readonly middlewareSources: ReadonlyMap<string, string>;
  /** Logic function name → its source; empty without logic functions. */
  readonly logicSources?: ReadonlyMap<string, string>;
  /** Text of custom/python/middleware.py: native functions that replace transpiled ones of the same name. */
  readonly middleware?: string;
  /** Also generate the async client (asyncio, standard library only; Python 3.8 and later, never py27). */
  readonly async?: boolean;
}

/** The runtime file that only an async client needs. */
const ASYNC_RUNTIME = "aio.py";

/** The kit as one package gets it: without the async runtime unless the package has an async client. */
export function kitFor(kit: PythonKit, enabled: boolean): PythonKit {
  return enabled ? kit : { ...kit, files: kit.files.filter((file) => file.path !== ASYNC_RUNTIME) };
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

function vendor(file: { readonly path: string; readonly text: string }, kit: PythonKit, header: readonly string[]): { text: string; blocks: readonly Block[] } {
  const parsed = parseBlocks(file.text, { commentPrefix: "#", file: file.path });
  if (parsed.errors.length > 0) throw new Error(`kit file ${file.path} is invalid: ${parsed.errors.map((error) => error.message).join("; ")}`);
  const writer = python();
  header.forEach((line) => writer.line(line));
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

const CUSTOM_FILE = "custom/python/middleware.py";

function transpile(ir: Ir, name: string, sources: ReadonlyMap<string, string>): string {
  const middleware = ir.middlewares.find((candidate) => candidate.name === name);
  const source = sources.get(name);
  if (middleware === undefined || source === undefined) throw new Error(`middleware ${name} has no source to transpile`);
  try {
    return transpileMiddleware({ name, source, config: middleware.config }, "python", { configKey: snake, functions: ir.logic ?? [], logicName: LOGIC_NAME });
  } catch (error: unknown) {
    if (!(error instanceof TranspileError)) throw error;
    throw new Error(`${error.message}\nTo keep this middleware as written, write def ${pythonName(name)}(request, call_next, ctx) in ${CUSTOM_FILE}; it replaces the transpiled one.`);
  }
}

/** Transpiled middleware first, then the author's native functions, which replace transpiled ones of the same name. */
function emitMiddleware(ir: Ir, sources: ReadonlyMap<string, string>, custom: string | undefined, header: string, style: PythonStyle): string {
  const native = (name: string): boolean => custom !== undefined && new RegExp(`^def ${pythonName(name)}\\(`, "m").test(custom);
  const writer = preamble(python().line(header), style, false)
    .line("# Middleware transpiled from the TypeScript definition (spec/subset.md).")
    .line(`# Functions in ${CUSTOM_FILE} replace transpiled ones of the same name.`)
    .line("import math  # noqa: F401")
    .line("import random  # noqa: F401")
    .line()
    .line(`from ._runtime.lang import ${[...PYTHON_HELPERS, "js_message"].sort().join(", ")}  # noqa: F401`)
    .line("from ._runtime.compat import json_loads  # noqa: F401");
  // Middleware may call the project's logic functions.
  if ((ir.logic ?? []).length > 0) writer.line("from . import logic as _logic  # noqa: F401");
  for (const middleware of ir.middlewares.filter((candidate) => !native(candidate.name))) {
    writer.line().line();
    transpile(ir, middleware.name, sources).trimEnd().split("\n").forEach((line) => writer.line(line));
  }
  if (custom === undefined) return writer.toString();
  return `${writer.line().line().line(`# Copied from ${CUSTOM_FILE}.`).toString()}${custom}`;
}

/** Calls of logic functions are qualified, so no parameter or local of the caller can hide them. */
const LOGIC_NAME = (name: string): string => `_logic.${pythonName(name)}`;

/** logic.py: the definition's logic functions, transpiled; parameters are the inputs in snake_case. */
function emitLogic(ir: Ir, sources: ReadonlyMap<string, string>, header: string, style: PythonStyle): string {
  const writer = preamble(python().line(header), style, false)
    .line("# Logic functions transpiled from the TypeScript definition (spec/subset.md).")
    .line("import math  # noqa: F401")
    .line("import random  # noqa: F401")
    .line("import sys")
    .line()
    .line(`from ._runtime.lang import ${[...PYTHON_HELPERS, "js_message"].sort().join(", ")}  # noqa: F401`)
    .line("from ._runtime.compat import json_loads  # noqa: F401")
    .line()
    .line("_logic = sys.modules[__name__]");
  for (const logic of ir.logic ?? []) {
    const source = sources.get(logic.name);
    if (source === undefined) throw new Error(`logic function ${logic.name} has no source to transpile`);
    const [signature, ...body] = transpileLogic(logic, source, "python", { functions: ir.logic ?? [], logicName: LOGIC_NAME }).trimEnd().split("\n");
    writer.line().line().line(signature ?? "");
    const documentation = logic.doc;
    if (documentation !== undefined) writer.indent((doc) => docstring(doc, [documentation]));
    body.forEach((line) => writer.line(line));
  }
  return writer.toString();
}

function emitInit(ir: Ir, header: string, asynchronous: boolean): string {
  const errors = [...new Set(ir.operations.flatMap((operation) => operation.errors.map((error) => errorClass(error.name))))].sort();
  const models = ir.types.flatMap((named) => (named.type.kind === "union" || named.type.kind === "oneOf" ? [`Unknown${named.name}`, named.name] : [named.name]));
  const hooks = (ir.webhooks ?? []).map(webhookFunction);
  const logic = (ir.logic ?? []).map((entry) => pythonName(entry.name));
  const credentials = ir.middlewares.some((middleware) => middleware.config.some((item) => item.credential === true));
  const names = [clientName(ir), ...(asynchronous ? [asyncClientName(ir)] : []), "SERVERS", ...logic, ...errors, ...models, "ApiError", "TransportError", ...(credentials ? ["CredentialError"] : []), "DecodeError", "UNSET", "CallOptions", "RetryPolicy", "MiddlewareEntry", "RawResult", "entry", "HttpRequest", "HttpResponse", "ServerSentEvent", "WaitTimeoutError", "MultipartForm", "Tracer", "Span", "SpanResult", "log_listener", "new_traceparent", "format_traceparent", "parse_traceparent", ...(hooks.length === 0 ? [] : [...hooks, "WebhookSignatureError"])];
  const writer = python().line(header);
  writer.line(`from .client import ${clientName(ir)}, ${asynchronous ? `${asyncClientName(ir)}, ` : ""}SERVERS`);
  if (errors.length > 0) writer.line(`from .errors import ${errors.join(", ")}`);
  if (models.length > 0) writer.line(`from .models import ${models.join(", ")}`);
  writer.line("from ._runtime.errors import ApiError, TransportError");
  if (credentials) writer.line("from ._runtime.credentials import CredentialError");
  writer.line("from ._runtime.resilience import RetryPolicy");
  writer.line("from ._runtime.models import UNSET, DecodeError");
  writer.line("from ._runtime.client import CallOptions, MiddlewareEntry, RawResult, entry");
  writer.line("from ._runtime.http import HttpRequest, HttpResponse");
  writer.line("from ._runtime.sse import ServerSentEvent");
  writer.line("from ._runtime.wait import WaitTimeoutError");
  writer.line("from ._runtime.multipart import MultipartForm");
  writer.line("from ._runtime.observe import Span, SpanResult, Tracer, format_traceparent, log_listener, new_traceparent, parse_traceparent");
  if (logic.length > 0) writer.line(`from .logic import ${logic.join(", ")}`);
  if (hooks.length > 0) writer.line(`from .webhooks import ${[...hooks, "WebhookSignatureError"].join(", ")}`);
  writer.line();
  writer.line(`__all__ = [${names.map(str).join(", ")}]`);
  return writer.toString();
}

function emitPyproject(input: PythonInput): string {
  const writer = python()
    .line("[project]")
    .line(`name = ${str(input.packageName)}`)
    .line(`version = ${str(input.version)}`)
    .line(`description = ${str(splitLines(input.ir.doc ?? input.ir.name).join(" "))}`)
    .line('readme = "README.md"')
    .line(`requires-python = ${str(pep440(input.kit.supports))}`)
    .line("dependencies = []")
    .line()
    // PEP 517/518: pip, build and uv need to know how to build the package; setuptools finds the module by its folder.
    .line("[build-system]")
    // setuptools 61 reads the [project] table; its last release for Python 2.7 is older, so the py27 variant asks for no minimum.
    .line(`requires = [${str(input.kit.syntax === "py27" ? "setuptools" : "setuptools>=61")}]`)
    .line('build-backend = "setuptools.build_meta"')
    .line()
    .line("[tool.setuptools.packages.find]")
    .line(`include = [${str(`${input.module}*`)}]`)
    .line()
    .line("[tool.setuptools.package-data]")
    .line(`${str(input.module)} = ["py.typed"]`);
  // Type checkers read the default package as the Python 3.8 it runs on: the Python 2.7 branches of the runtime are not checked.
  // The py27 variant is not annotated and has no checker settings.
  if (input.kit.syntax !== "py27") writer.line().line("[tool.pyright]").line('pythonVersion = "3.8"').line("defineConstant = { PY2 = false }").line("reportPossiblyUnboundVariable = false");
  return writer.toString();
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

  const style: PythonStyle = input.kit.syntax === "py27" ? { py27: true } : PY3;
  const asynchronous = input.async === true;
  if (asynchronous && style.py27) {
    throw new Error("async: true cannot be used with the Python 2.7 variant: async def needs Python 3.5 and the runtime needs 3.8. Remove async from this target (the default package can still have it) or build without the py27 variant.");
  }
  if (asynchronous && !input.kit.files.some((file) => file.path === ASYNC_RUNTIME)) throw new Error(`async: true needs the kit's ${ASYNC_RUNTIME}`);
  const blocks: LockBlockInput[] = [];
  for (const file of [...kitFor(input.kit, asynchronous).files].sort((a, b) => (a.path < b.path ? -1 : 1))) {
    const vendored = vendor(file, input.kit, style.py27 ? [header, "# -*- coding: utf-8 -*-"] : [header]);
    add(`${input.module}/_runtime/${file.path}`, vendored.text, vendored.blocks.map((block) => `block:${block.id}`));
    vendored.blocks.forEach((block) => blocks.push({ id: block.id, versions: block.versions ?? "*", code: block.code }));
  }
  add(`${input.module}/models.py`, emitModels(ir, header, style), types);
  add(`${input.module}/errors.py`, emitErrors(ir, header, style), operations);
  add(`${input.module}/middleware.py`, emitMiddleware(ir, input.middlewareSources, input.middleware, header, style), ir.middlewares.map((entry) => `middleware:${entry.name}`));
  add(`${input.module}/client.py`, emitClient(ir, header, { name: input.packageName, version: input.version }, style, asynchronous), ["ir:servers", ...operations]);
  add(`${input.module}/testing.py`, emitTesting(ir, header, style, asynchronous), [...types, ...operations]);
  if ((ir.logic ?? []).length > 0) add(`${input.module}/logic.py`, emitLogic(ir, input.logicSources ?? new Map(), header, style), (ir.logic ?? []).map((entry) => `ir:logic.${entry.name}`));
  if ((ir.webhooks ?? []).length > 0) add(`${input.module}/webhooks.py`, emitWebhooks(ir, header, style), (ir.webhooks ?? []).map((hook) => `ir:webhooks.${hook.name}`));
  add(`${input.module}/__init__.py`, emitInit(ir, header, asynchronous), ["ir"]);
  add(`${input.module}/py.typed`, "", ["config"]);
  add("pyproject.toml", emitPyproject(input), ["config"]);
  add("README.md", emitReadme(input), ["config", "ir"]);
  return { files: createFileTree(files), trace, blocks };
}
