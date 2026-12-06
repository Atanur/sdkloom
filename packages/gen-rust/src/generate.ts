// Generates the Rust SDK as an in-memory file tree: one crate with the vendored kit as its runtime module.

import { createFileTree, sha256, splitLines, type FileTree, type LockBlockInput } from "@sdkloom/codegen";
import type { Ir } from "@sdkloom/ir";
import { parseBlocks, type Block } from "@sdkloom/kit";
import { rustName, rustType as checkedRustType, inputType, transpileLogic, transpileMiddleware, TranspileError } from "@sdkloom/transpile";
import { emitAsyncClient } from "./emit-async.ts";
import { emitClientFile } from "./emit-client.ts";
import { emitWebhooks } from "./emit-webhooks.ts";
import { emitMock } from "./emit-mock.ts";
import { emitModels } from "./emit-models.ts";
import { doc, rust, snake, toml } from "./names.ts";

export interface RustKit {
  readonly name: string;
  readonly version: string;
  readonly supports: string;
  /** Files of the kit's runtime module, e.g. { path: "http.rs", text }. */
  readonly files: readonly { readonly path: string; readonly text: string }[];
}

export interface RustInput {
  readonly ir: Ir;
  readonly kit: RustKit;
  /** Crate name on crates.io, e.g. "acme-payments". */
  readonly crateName: string;
  readonly version: string;
  readonly sdkloomVersion: string;
  readonly source: string;
  readonly middlewareSources: ReadonlyMap<string, string>;
  /** Logic function name → its source; empty without logic functions. */
  readonly logicSources?: ReadonlyMap<string, string>;
  /** Text of custom/rust/middleware.rs: native functions that replace transpiled ones of the same name. */
  readonly middleware?: string;
  /** SPDX license id for Cargo.toml. */
  readonly license?: string;
  /** Also generate AsyncClient (std only: each call runs on a thread; see kit blocks aio.blocking and aio.stream). */
  readonly async?: boolean;
}

export interface RustOutput {
  readonly files: FileTree;
  readonly trace: ReadonlyMap<string, readonly string[]>;
  readonly blocks: readonly LockBlockInput[];
}

const TAG_LINE = /^\s*\/\/\s*@([a-z][a-z-]*)\b/;
/** Lines of the kit's runtime/mod.rs that exist only with an async client end in this marker. */
const ASYNC_MARK = " // opt-in: async";
/** The runtime file that only an async client needs. */
const ASYNC_RUNTIME = "aio.rs";

/** The kit as one crate gets it: without the async runtime (file and module lines) unless the crate has an async client. */
export function kitFor(kit: RustKit, enabled: boolean): RustKit {
  const files = kit.files
    .filter((file) => enabled || file.path !== ASYNC_RUNTIME)
    .map((file) => (file.path !== "mod.rs" ? file : { ...file, text: file.text.split("\n").filter((line) => enabled || !line.endsWith(ASYNC_MARK)).map((line) => (enabled && line.endsWith(ASYNC_MARK) ? line.slice(0, -ASYNC_MARK.length) : line)).join("\n") }));
  return { ...kit, files };
}
const CRATE_NAME = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
export const CUSTOM_FILE = "custom/rust/middleware.rs";

/** "acme-payments" → "acme_payments": the name Rust code uses for the crate. */
export function libraryName(crateName: string): string {
  return crateName.replaceAll("-", "_");
}

function blockDoc(block: Block, kit: RustKit): string[] {
  return [
    block.summary ?? "",
    "",
    `Supported versions: Rust ${block.versions ?? kit.supports}`,
    "Sources:",
    ...block.sources.flatMap((source) => [`  [${source.index}] ${source.url}`, ...block.quotes.filter((quote) => quote.index === source.index).map((quote) => `      "${quote.text}"`)]),
    `  Retrieved: ${block.retrieved ?? "unknown"}`,
    `Provenance: block ${block.id} · kit ${kit.name} ${kit.version} · sha256:${sha256(block.code).slice(0, 12)}`,
  ];
}

function vendor(file: { readonly path: string; readonly text: string }, kit: RustKit, header: string): { text: string; blocks: readonly Block[] } {
  const parsed = parseBlocks(file.text, { commentPrefix: "//", file: file.path });
  if (parsed.errors.length > 0) throw new Error(`kit file ${file.path} is invalid: ${parsed.errors.map((error) => error.message).join("; ")}`);
  const writer = rust().line(header);
  let index = 0;
  let inMetadata = false;
  for (const line of file.text.split("\n")) {
    const tag = TAG_LINE.exec(line)?.[1];
    if (tag === "block") {
      const block = parsed.blocks[index];
      index += 1;
      inMetadata = true;
      if (block !== undefined) blockDoc(block, kit).forEach((text) => writer.line(text === "" ? "//" : `// ${text}`));
      continue;
    }
    if (tag === "end" || (inMetadata && tag !== undefined)) continue;
    inMetadata = false;
    writer.line(line);
  }
  return { text: writer.toString(), blocks: parsed.blocks };
}

/** Middleware the author wrote natively in custom/rust/middleware.rs. */
export function nativeMiddleware(ir: Ir, custom: string | undefined): Set<string> {
  return new Set(ir.middlewares.map((entry) => entry.name).filter((name) => custom !== undefined && new RegExp(`^\\s*(pub(\\(crate\\))?\\s+)?fn ${rustName(name)}\\s*\\(`, "m").test(custom)));
}

function transpile(ir: Ir, name: string, sources: ReadonlyMap<string, string>): string {
  const middleware = ir.middlewares.find((candidate) => candidate.name === name);
  const source = sources.get(name);
  if (middleware === undefined || source === undefined) throw new Error(`middleware ${name} has no source to transpile`);
  try {
    return transpileMiddleware({ name, source, config: middleware.config }, "rust", logicOptions(ir));
  } catch (error: unknown) {
    if (!(error instanceof TranspileError)) throw error;
    throw new Error(
      `${error.message}\nTo keep this middleware as written, write pub fn ${rustName(name)}(req: Request, next: Next, ctx: &Context) -> Result<Response, Error> in ${CUSTOM_FILE}; it replaces the transpiled one.`,
    );
  }
}

function emitMiddleware(ir: Ir, sources: ReadonlyMap<string, string>, custom: string | undefined, header: string): string {
  const native = nativeMiddleware(ir, custom);
  const writer = rust().line(header).line("//! Middleware transpiled from the TypeScript definition (spec/subset.md).").line(`//! Functions in ${CUSTOM_FILE} replace transpiled ones of the same name.`);
  writer.line("#![allow(unused_imports, non_snake_case)]").line().line("use crate::runtime::lang::*;").line("use crate::runtime::{Context, Error, Json, Next, Request, Response};");
  ir.middlewares
    .filter((entry) => !native.has(entry.name))
    .forEach((entry) => {
      writer.line();
      transpile(ir, entry.name, sources).trimEnd().split("\n").forEach((line) => writer.line(line));
    });
  if (custom === undefined) return writer.toString();
  return `${writer.line().line(`// Copied from ${CUSTOM_FILE}.`).toString()}${custom}`;
}

/** Middleware and logic call the project's logic functions through their public snake_case wrappers. */
function logicOptions(ir: Ir): { readonly functions: Ir["logic"] & object; readonly logicName: (name: string) => string } {
  return { functions: ir.logic ?? [], logicName: (name) => `crate::logic::${rustName(snake(name))}` };
}

/**
 * logic.rs: the definition's logic functions, transpiled into a private module and exported as snake_case functions
 * with the same inputs (strings as &str).
 */
function emitLogic(ir: Ir, sources: ReadonlyMap<string, string>, header: string): string {
  const writer = rust().line(header).line("//! Logic functions transpiled from the TypeScript definition (spec/subset.md).").line().line("use crate::runtime::Error;").line();
  writer.line("mod transpiled {").indent((module) => {
    module.line("#![allow(unused_imports, non_snake_case)]").line("use crate::runtime::lang::*;").line("use crate::runtime::{Error, Json};");
    for (const logic of ir.logic ?? []) {
      const source = sources.get(logic.name);
      if (source === undefined) throw new Error(`logic function ${logic.name} has no source to transpile`);
      module.line();
      transpileLogic(logic, source, "rust", logicOptions(ir)).trimEnd().split("\n").forEach((line) => module.line(line));
    }
  });
  writer.line("}");
  for (const logic of ir.logic ?? []) {
    const params = logic.input.map((field) => {
      const type = checkedRustType(inputType(field));
      return `${rustName(snake(field.name))}: ${type === "String" ? "&str" : type}`;
    });
    writer.line();
    if (logic.doc !== undefined) doc(writer, [logic.doc]);
    const result = checkedRustType(inputType({ name: logic.name, type: logic.returns, optional: false, nullable: false }));
    writer.line(`pub fn ${rustName(snake(logic.name))}(${params.join(", ")}) -> Result<${result}, Error> {`);
    writer.indent((body) => body.line(`transpiled::${rustName(logic.name)}(${logic.input.map((field) => rustName(snake(field.name))).join(", ")})`));
    writer.line("}");
  }
  return writer.toString();
}

function emitLib(input: RustInput, header: string): string {
  const hooks = (input.ir.webhooks ?? []).length > 0;
  const asynchronous = input.async === true;
  const logic = (input.ir.logic ?? []).length > 0;
  const writer = rust().line(header);
  splitLines(input.ir.doc ?? input.ir.name).forEach((line) => writer.line(line === "" ? "//!" : `//! ${line}`));
  writer
    .line("//!")
    .line("//! Standard library only. Start with `Client::new(Options::default())`; test with `mock::mock_client`.")
    .line();
  if (asynchronous) writer.line("pub mod async_client;");
  writer.line("pub mod client;");
  if (logic) writer.line("pub mod logic;");
  writer
    .line("mod middleware;")
    .line("pub mod mock;")
    .line("pub mod models;")
    .line("pub mod runtime;");
  if (hooks) writer.line("pub mod webhooks;");
  writer
    .line()
    .line("pub use client::*;")
    .line("pub use models::*;")
    .line("pub use runtime::{ApiError, CallOptions, Decimal, Error, EventStream, Json, MiddlewareEntry, MultipartForm, Pager, RawResult, Request, Response, ServerSentEvent, ToJson, Transport};");
  if (asynchronous) writer.line("pub use async_client::AsyncClient;");
  if (logic) writer.line("pub use logic::*;");
  if (hooks) writer.line("pub use webhooks::*;");
  return writer.toString();
}

function emitCargo(input: RustInput): string {
  return rust()
    .line("[package]")
    .line(`name = ${toml(input.crateName)}`)
    .line(`version = ${toml(input.version)}`)
    .line('edition = "2021"')
    .line(`rust-version = ${toml(input.kit.supports.replace(/^>=/, ""))}`)
    .line(`description = ${toml(splitLines(input.ir.doc ?? input.ir.name).join(" "))}`)
    .line(`license = ${toml(input.license ?? "UNLICENSED")}`)
    .line('readme = "README.md"')
    .line()
    .line("[dependencies]")
    .toString();
}

function emitReadme(input: RustInput): string {
  const writer = rust().line(`# ${input.crateName}`).line();
  splitLines(input.ir.doc ?? "").forEach((line) => writer.line(line));
  writer
    .line()
    .line(`> Generated by sdkloom ${input.sdkloomVersion} from \`${input.source}\`. Do not edit by hand: run \`sdkloom build\`.`)
    .line()
    .line("```rust")
    .line(`let client = ${libraryName(input.crateName)}::Client::new(${libraryName(input.crateName)}::Options::default())?;`)
    .line("```")
    .line()
    .line(`Standard library only. Rust ${input.kit.supports}. The default transport speaks plain HTTP; for https, give \`Options::transport\` an implementation of \`Transport\` on a TLS-capable HTTP library. Test helpers: \`${libraryName(input.crateName)}::mock::mock_client\` and \`mock::examples\`.`);
  if (input.async === true) {
    writer
      .line()
      .line(`Async: \`${libraryName(input.crateName)}::AsyncClient\` has the same operations returning futures that any executor can await (tokio, async-std, …). The standard library has no executor or async I/O, so each call runs the blocking client on a thread of its own and wakes the task when it is done; an open event stream or paginated iteration holds one thread. Test helper: \`mock::async_mock_client\`.`);
  }
  return writer.toString();
}

export function generateRust(input: RustInput): RustOutput {
  const { ir } = input;
  if (!CRATE_NAME.test(input.crateName)) throw new Error(`invalid crate name ${input.crateName}: use letters, digits, - and _`);
  const header = `// Generated by sdkloom ${input.sdkloomVersion} from ${input.source}. Do not edit: run \`sdkloom build\` to regenerate.`;
  const files: [string, string][] = [];
  const trace = new Map<string, readonly string[]>();
  const add = (path: string, text: string, from: readonly string[]): void => {
    files.push([path, text]);
    trace.set(path, from);
  };
  const operations = ir.operations.map((operation) => `ir:operations.${operation.name}`);
  const types = ir.types.map((named) => `ir:types.${named.name}`);

  const blocks: LockBlockInput[] = [];
  const asynchronous = input.async === true;
  if (asynchronous && !input.kit.files.some((file) => file.path === ASYNC_RUNTIME)) throw new Error(`async: true needs the kit's ${ASYNC_RUNTIME}`);
  for (const file of [...kitFor(input.kit, asynchronous).files].sort((a, b) => (a.path < b.path ? -1 : 1))) {
    const vendored = vendor(file, input.kit, header);
    add(`src/runtime/${file.path}`, vendored.text, vendored.blocks.map((block) => `block:${block.id}`));
    vendored.blocks.forEach((block) => blocks.push({ id: block.id, versions: block.versions ?? "*", code: block.code }));
  }
  add("src/models.rs", emitModels(ir, header), types);
  add("src/middleware.rs", emitMiddleware(ir, input.middlewareSources, input.middleware, header), ir.middlewares.map((entry) => `middleware:${entry.name}`));
  add("src/client.rs", emitClientFile(ir, header, { name: input.crateName, version: input.version }), ["ir:servers", ...operations]);
  add("src/mock.rs", emitMock(ir, header, asynchronous), [...types, ...operations]);
  if (asynchronous) add("src/async_client.rs", emitAsyncClient(ir, header), operations);
  if ((ir.webhooks ?? []).length > 0) add("src/webhooks.rs", emitWebhooks(ir, header), (ir.webhooks ?? []).map((hook) => `ir:webhooks.${hook.name}`));
  if ((ir.logic ?? []).length > 0) add("src/logic.rs", emitLogic(ir, input.logicSources ?? new Map(), header), (ir.logic ?? []).map((entry) => `ir:logic.${entry.name}`));
  add("src/lib.rs", emitLib(input, header), ["ir"]);
  add("Cargo.toml", emitCargo(input), ["config"]);
  add("README.md", emitReadme(input), ["config", "ir"]);
  return { files: createFileTree(files), trace, blocks };
}
