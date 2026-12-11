// Generates the Go SDK as an in-memory file tree: one module with the SDK package, the vendored kit and a mock package.

import { createFileTree, sha256, splitLines, type FileTree, type LockBlockInput } from "@sdkloom/codegen";
import type { Ir } from "@sdkloom/ir";
import { parseBlocks, type Block } from "@sdkloom/kit";
import { goName, transpileLogic, transpileMiddleware, TranspileError } from "@sdkloom/transpile";
import { emitClientFile } from "./emit-client.ts";
import { emitMock } from "./emit-mock.ts";
import { emitReadme } from "./emit-readme.ts";
import { emitErrors, emitModels } from "./emit-models.ts";
import { emitWebhooks } from "./emit-webhooks.ts";
import { doc, exported, go, RUNTIME, RUNTIME_DIR, str, runtimeImport } from "./names.ts";

export interface GoKit {
  readonly name: string;
  readonly version: string;
  readonly supports: string;
  /** Files of the kit's sdkruntime package, e.g. { path: "http.go", text }. */
  readonly files: readonly { readonly path: string; readonly text: string }[];
}

export interface GoInput {
  readonly ir: Ir;
  readonly kit: GoKit;
  /** Module path, e.g. "github.com/acme/payments". */
  readonly module: string;
  /** Package name, e.g. "payments". */
  readonly packageName: string;
  readonly version: string;
  readonly sdkloomVersion: string;
  readonly source: string;
  /** Middleware name → TypeScript source, transpiled to Go. */
  readonly middlewareSources: ReadonlyMap<string, string>;
  /** Logic function name → its source; empty without logic functions. */
  readonly logicSources?: ReadonlyMap<string, string>;
  /** Text of custom/go/middleware.go: native functions that replace transpiled ones of the same name. */
  readonly middleware?: string;
}

export interface GoOutput {
  readonly files: FileTree;
  readonly trace: ReadonlyMap<string, readonly string[]>;
  readonly blocks: readonly LockBlockInput[];
}

const TAG_LINE = /^\s*\/\/\s*@([a-z][a-z-]*)\b/;
const MODULE_PATH = /^[a-z0-9][a-z0-9.\-_/]*[a-z0-9]$/;
const PACKAGE_NAME = /^[a-z][a-z0-9]*$/;
export const CUSTOM_FILE = "custom/go/middleware.go";

/** "github.com/acme/payments-sdk" → "paymentssdk": Go package names are short, lower case, without separators. */
export function defaultPackage(module: string): string {
  const last = module.split("/").filter((part) => !/^v\d+$/.test(part)).at(-1) ?? module;
  const name = last.toLowerCase().replace(/[^a-z0-9]/g, "");
  return /^[a-z]/.test(name) ? name : `sdk${name}`;
}

function blockDoc(block: Block, kit: GoKit): string[] {
  return [
    block.summary ?? "",
    "",
    `Supported versions: Go ${block.versions ?? kit.supports}`,
    "Sources:",
    ...block.sources.flatMap((source) => [`  [${source.index}] ${source.url}`, ...block.quotes.filter((quote) => quote.index === source.index).map((quote) => `      "${quote.text}"`)]),
    `  Retrieved: ${block.retrieved ?? "unknown"}`,
    `Provenance: block ${block.id} · kit ${kit.name} ${kit.version} · sha256:${sha256(block.code).slice(0, 12)}`,
  ];
}

function vendor(file: { readonly path: string; readonly text: string }, kit: GoKit, header: string): { text: string; blocks: readonly Block[] } {
  const parsed = parseBlocks(file.text, { commentPrefix: "//", file: file.path });
  if (parsed.errors.length > 0) throw new Error(`kit file ${file.path} is invalid: ${parsed.errors.map((error) => error.message).join("; ")}`);
  const writer = go().line(header);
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

/** Middleware the author wrote natively in custom/go/middleware.go. */
export function nativeMiddleware(ir: Ir, custom: string | undefined): Set<string> {
  return new Set(ir.middlewares.map((entry) => entry.name).filter((name) => custom !== undefined && new RegExp(`^func ${goName(name)}\\(`, "m").test(custom)));
}

function transpile(ir: Ir, name: string, sources: ReadonlyMap<string, string>): string {
  const middleware = ir.middlewares.find((candidate) => candidate.name === name);
  const source = sources.get(name);
  if (middleware === undefined || source === undefined) throw new Error(`middleware ${name} has no source to transpile`);
  try {
    return transpileMiddleware({ name, source, config: middleware.config }, "go", { functions: ir.logic ?? [], logicName: exported });
  } catch (error: unknown) {
    if (!(error instanceof TranspileError)) throw error;
    throw new Error(
      `${error.message}\nTo keep this middleware as written, write func ${goName(name)}(req sdkruntime.Request, next sdkruntime.Next, ctx sdkruntime.Context) (sdkruntime.Response, error) in ${CUSTOM_FILE}; it replaces the transpiled one.`,
    );
  }
}

function emitMiddleware(ir: Ir, sources: ReadonlyMap<string, string>, native: ReadonlySet<string>, header: string, pkg: string, module: string): string {
  const writer = go().line(header).line("// Middleware transpiled from the TypeScript definition (spec/subset.md).").line(`// Functions in ${CUSTOM_FILE} replace transpiled ones of the same name.`).line(`package ${pkg}`).line().line("import (");
  writer.indent((block) => ["math", "math/rand", runtimeImport(module)].forEach((path) => block.line(str(path))));
  writer.line(")").line();
  writer.line("var (").indent((block) => block.line("_ = math.Abs").line("_ = rand.Float64").line(`_ = ${RUNTIME}.JsStr`)).line(")");
  ir.middlewares
    .filter((entry) => !native.has(entry.name))
    .forEach((entry) => {
      writer.line();
      transpile(ir, entry.name, sources).trimEnd().split("\n").forEach((line) => writer.line(line));
    });
  return writer.toString();
}

/** logic.go: the definition's logic functions, transpiled and exported; each also returns an error. */
function emitLogic(ir: Ir, sources: ReadonlyMap<string, string>, header: string, pkg: string, module: string): string {
  const writer = go().line(header).line("// Logic functions transpiled from the TypeScript definition (spec/subset.md).").line(`package ${pkg}`).line().line("import (");
  writer.indent((block) => ["math", "math/rand", runtimeImport(module)].forEach((path) => block.line(str(path))));
  writer.line(")").line();
  writer.line("var (").indent((block) => block.line("_ = math.Abs").line("_ = rand.Float64").line(`_ = ${RUNTIME}.JsStr`)).line(")");
  for (const logic of ir.logic ?? []) {
    const source = sources.get(logic.name);
    if (source === undefined) throw new Error(`logic function ${logic.name} has no source to transpile`);
    const name = exported(logic.name);
    writer.line();
    if (logic.doc === undefined) writer.line(`// ${name} is a function of the API, transpiled from its definition.`);
    else splitLines(logic.doc).forEach((line, index) => writer.line(index === 0 ? `// ${name} implements: ${line}` : `// ${line}`));
    transpileLogic(logic, source, "go", { functions: ir.logic ?? [], logicName: exported })
      .trimEnd()
      .split("\n")
      .forEach((line, index) => writer.line(index === 0 ? line.replace(`func ${goName(logic.name)}(`, `func ${name}(`) : line));
  }
  return writer.toString();
}

/** Runtime types an application names (to implement a Transport, write middleware, match errors); the kit itself is internal. */
const FACADE_TYPES = [
  "APIError", "ArgumentError", "CallOption", "Clock", "Context", "DecodeError", "Decimal", "EventListener", "HTTPTransport", "Header", "Middleware", "MiddlewareEntry", "MultipartForm", "MultipartPart", "Next",
  "OperationInfo", "Request", "Response", "RetryPolicy", "SdkInfo", "SendOptions", "Span", "SpanResult", "Tracer", "Traceparent", "Transport", "TransportError", "TransportFunc", "WaitTimeoutError", "WebhookSignatureError",
];

/** Runtime functions an application calls; the generic ones are wrapped, as Go before 1.24 cannot alias a generic type. */
const FACADE_FUNCTIONS: readonly (readonly [name: string, declaration: string, body: string])[] = [
  ["Some", "[T any](value T) sdkruntime.Opt[T]", "sdkruntime.Some(value)"],
  ["Ptr", "[T any](value T) *T", "sdkruntime.Ptr(value)"],
  ["WithTimeout", "(ms int64) sdkruntime.CallOption", "sdkruntime.WithTimeout(ms)"],
  ["WithRetry", "(policy sdkruntime.RetryPolicy) sdkruntime.CallOption", "sdkruntime.WithRetry(policy)"],
  ["WithIdempotencyKey", "(key string) sdkruntime.CallOption", "sdkruntime.WithIdempotencyKey(key)"],
  ["WithHeader", "(name, value string) sdkruntime.CallOption", "sdkruntime.WithHeader(name, value)"],
  ["WithBaseURL", "(url string) sdkruntime.CallOption", "sdkruntime.WithBaseURL(url)"],
  ["WithURL", "(url string) sdkruntime.CallOption", "sdkruntime.WithURL(url)"],
  ["NewRequest", "(method, url string) sdkruntime.Request", "sdkruntime.NewRequest(method, url)"],
  ["SystemClock", "() sdkruntime.Clock", "sdkruntime.SystemClock()"],
  ["Entry", "(name string, middleware sdkruntime.Middleware, config map[string]any) sdkruntime.MiddlewareEntry", "sdkruntime.Entry(name, middleware, config)"],
  ["LogListener", "(log func(level, name string, fields map[string]any)) sdkruntime.EventListener", "sdkruntime.LogListener(log)"],
  ["NewTraceparent", "() string", "sdkruntime.NewTraceparent()"],
  ["FormatTraceparent", "(traceID, spanID string, sampled bool) (string, error)", "sdkruntime.FormatTraceparent(traceID, spanID, sampled)"],
  ["ParseTraceparent", "(value string) (sdkruntime.Traceparent, bool)", "sdkruntime.ParseTraceparent(value)"],
];

/** Facade names that exist only when a middleware has a credential option (so other SDKs are unchanged). */
const CREDENTIAL_TYPES = ["Credential", "CredentialError"];
const CREDENTIAL_FUNCTIONS: typeof FACADE_FUNCTIONS = [["StaticCredential", "(text string) sdkruntime.Credential", "sdkruntime.StaticCredential(text)"]];

/** Names the SDK package declares at the top level in the given files. */
function declaredNames(files: readonly string[]): Set<string> {
  const names = new Set<string>();
  for (const text of files) for (const match of text.matchAll(/^(?:type|func|var|const)\s+([A-Za-z_]\w*)/gm)) names.add(match[1] ?? "");
  return names;
}

/**
 * runtime.go: what an application needs from the kit. The kit lives in internal/sdkruntime, so the application cannot
 * import it; these aliases and wrappers keep every type and helper of the API usable. A name the SDK already declares
 * (a model called Request, say) keeps its meaning and is not re-exported.
 */
function emitFacade(header: string, pkg: string, module: string, taken: ReadonlySet<string>, credentials: boolean): string {
  const writer = go().line(header).line(`package ${pkg}`).line().line(`import ${str(runtimeImport(module))}`).line();
  const types = [...FACADE_TYPES, ...(credentials ? CREDENTIAL_TYPES : [])].filter((name) => !taken.has(name));
  doc(writer, ["Types of the SDK's runtime that an application names. The runtime package itself is internal to the module.", "", "Generic runtime types (Opt, Pager, Result, EventStream) are returned and accepted as they are: use Some to make an Opt, and let type inference name the rest."]);
  writer.line("type (").indent((block) => types.forEach((name) => block.line(`${name} = ${RUNTIME}.${name}`))).line(")").line();
  for (const [name, declaration, body] of [...FACADE_FUNCTIONS, ...(credentials ? CREDENTIAL_FUNCTIONS : [])].filter(([name]) => !taken.has(name))) {
    doc(writer, [`${name} is ${RUNTIME}.${name}.`]);
    writer.line(`func ${name}${declaration} {`).indent((fn) => fn.line(`return ${body}`)).line("}").line();
  }
  return writer.toString();
}

/** The author's native middleware with its package and kit import pointed at the generated module. */
function emitCustom(custom: string, header: string, pkg: string, module: string): string {
  const text = custom.replace(/^package\s+\w+/m, `package ${pkg}`).replaceAll(`"${RUNTIME}"`, str(runtimeImport(module)));
  return `${header}\n// Copied from ${CUSTOM_FILE}.\n${text}`;
}

export function generateGo(input: GoInput): GoOutput {
  const { ir } = input;
  if (!MODULE_PATH.test(input.module)) throw new Error(`invalid Go module path ${input.module}: use lower case, e.g. github.com/acme/payments`);
  if (!PACKAGE_NAME.test(input.packageName)) throw new Error(`invalid Go package name ${input.packageName}: use lower case letters and digits`);
  const header = `// Code generated by sdkloom ${input.sdkloomVersion} from ${input.source}. DO NOT EDIT.`;
  const files: [string, string][] = [];
  const trace = new Map<string, readonly string[]>();
  const add = (path: string, text: string, from: readonly string[]): void => {
    files.push([path, text]);
    trace.set(path, from);
  };
  const operations = ir.operations.map((operation) => `ir:operations.${operation.name}`);
  const types = ir.types.map((named) => `ir:types.${named.name}`);
  ir.types.forEach((named) => {
    const name = exported(named.name);
    if (name === "Client" || name === "RawClient" || name === "Options" || ir.operations.some((operation) => `${exported(operation.name)}Params` === name)) {
      throw new Error(`types.${named.name}: the Go name ${name} is taken by the client; rename the type`);
    }
  });

  const blocks: LockBlockInput[] = [];
  for (const file of [...input.kit.files].sort((a, b) => (a.path < b.path ? -1 : 1))) {
    const vendored = vendor(file, input.kit, header);
    add(`${RUNTIME_DIR}/${file.path}`, vendored.text, vendored.blocks.map((block) => `block:${block.id}`));
    vendored.blocks.forEach((block) => blocks.push({ id: block.id, versions: block.versions ?? "*", code: block.code }));
  }
  const native = nativeMiddleware(ir, input.middleware);
  add("models.go", emitModels(ir, header, input.packageName, input.module), types);
  add("errors.go", emitErrors(ir, header, input.packageName, input.module), operations);
  add("middleware.go", emitMiddleware(ir, input.middlewareSources, native, header, input.packageName, input.module), ir.middlewares.map((entry) => `middleware:${entry.name}`));
  if (input.middleware !== undefined) add("custom_middleware.go", emitCustom(input.middleware, header, input.packageName, input.module), ["custom"]);
  if ((ir.logic ?? []).length > 0) add("logic.go", emitLogic(ir, input.logicSources ?? new Map(), header, input.packageName, input.module), (ir.logic ?? []).map((entry) => `ir:logic.${entry.name}`));
  if ((ir.webhooks ?? []).length > 0) add("webhooks.go", emitWebhooks(ir, header, input.packageName, input.module), (ir.webhooks ?? []).map((hook) => `ir:webhooks.${hook.name}`));
  add("client.go", emitClientFile(ir, header, input.packageName, input.module, { name: input.module, version: input.version }), ["ir:servers", ...operations]);
  const taken = declaredNames([...files.filter(([path]) => !path.includes("/")).map(([, text]) => text)]);
  add("runtime.go", emitFacade(header, input.packageName, input.module, taken, ir.middlewares.some((entry) => entry.config.some((item) => item.credential === true))), ["config"]);
  add(`${input.packageName}mock/mock.go`, emitMock(ir, header, input.packageName, input.module), [...types, ...operations]);
  add("go.mod", `module ${input.module}\n\ngo ${input.kit.supports.replace(/^>=\s*/, "")}\n`, ["config"]);
  add("README.md", emitReadme(input), ["config", "ir"]);
  return { files: createFileTree(files), trace, blocks };
}
