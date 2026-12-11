// src/client.ts, src/errors.ts and src/middleware.ts.

import { createCodeWriter, type CodeWriter } from "@sdkloom/codegen";
import { bodyCursorPath, pagedItems, retainedPollParams, wireTypes, type Field, type Ir, type Middleware, type Operation, type Pagination, type Wait } from "@sdkloom/ir";
import { MODEL_HELPERS } from "./emit-models.ts";
import { constantName, docComment, errorClassName, importLine, memberDoc, pascal, propertyKey, quote, usedNames } from "./naming.ts";
import { bodyType, decoderExpr, encoderFn, headersName, headerSpec, headerType, operationResultType, requestKind, resultDecoder, resultKind, textEvents, tsType } from "./types.ts";

const CLIENT_OPTIONS = ["server", "baseUrl", "transport", "tls", "timeoutMs", "allowedPaginationOrigins", "middleware", "onEvent", "tracer", "clock"];

export function clientName(ir: Ir): string {
  return `${ir.name}Client`;
}

export function specName(operation: Operation): string {
  return `${constantName(operation.name)}_SPEC`;
}

export function argsName(operation: Operation): string {
  return `${pascal(operation.name)}Args`;
}

export function hasArgs(operation: Operation): boolean {
  return operation.params.length > 0 || operation.body !== undefined;
}

export function fieldType(field: Field): string {
  return `${tsType(field.type)}${field.nullable ? " | null" : ""}`;
}

/** Config fields of every middleware become client options; names must not clash with built-in options. */
export function configFields(ir: Ir): Field[] {
  const fields = new Map<string, Field>();
  for (const middleware of ir.middlewares) {
    for (const field of middleware.config) {
      if (CLIENT_OPTIONS.includes(field.name)) {
        throw new Error(`config field ${field.name} of middleware ${middleware.name} collides with a client option`);
      }
      if (!fields.has(field.name)) fields.set(field.name, field);
    }
  }
  return [...fields.values()];
}

/** The result type a caller sees: void for operations without a result. */
export function returnType(operation: Operation): string {
  const type = operationResultType(operation);
  return type === "undefined" ? "void" : type;
}

/** What a raw call resolves to: the result and the response, with typed headers when the operation declares any. */
function rawType(operation: Operation): string {
  return `RawResult<${operationResultType(operation)}${operation.responseHeaders === undefined ? "" : `, ${headersName(operation)}`}>`;
}

function emitHeaders(writer: CodeWriter, operation: Operation): void {
  if (operation.responseHeaders === undefined) return;
  docComment(writer, [`The response headers of ${operation.name}, converted to their types.`]);
  writer
    .line(`export interface ${headersName(operation)} {`)
    .indent((body) =>
      (operation.responseHeaders ?? []).forEach((header) => {
        docComment(body, memberDoc(header.doc, undefined));
        body.line(`readonly ${propertyKey(header.name)}${header.optional ? "?" : ""}: ${headerType(header)};`);
      }),
    )
    .line("}")
    .line();
}

export function emitErrors(ir: Ir, header: string): string {
  const statuses = new Map<string, number[]>();
  ir.operations.forEach((operation) =>
    operation.errors.forEach((error) => statuses.set(error.name, [...(statuses.get(error.name) ?? []), error.status])),
  );
  const writer = createCodeWriter().line(header).line();
  if (statuses.size === 0) return writer.line("export {};").toString();

  writer.line('import { ApiError } from "./runtime/errors.ts";').line();
  [...statuses.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .forEach(([name, codes]) => {
      docComment(writer, [`Thrown for HTTP ${[...new Set(codes)].sort().join(", ")} (${name}).`]);
      writer.line(`export class ${errorClassName(name)} extends ApiError {}`).line();
    });
  return writer.toString();
}

function configType(middleware: Middleware): string {
  if (middleware.config.length === 0) return "Record<string, never>";
  return `{ ${middleware.config.map((field) => `readonly ${propertyKey(field.name)}${field.optional ? "?" : ""}: ${fieldType(field)}`).join("; ")} }`;
}

/** A function's source keeps the indentation it had in the author's file; shift it back to column zero. */
function dedent(lines: readonly string[]): string[] {
  const closing = /^(\s*)[}\])]/.exec(lines[lines.length - 1] ?? "");
  if (lines.length < 2 || closing === null) return [...lines];
  const shift = closing[1]?.length ?? 0;
  return lines.map((line, index) => (index === 0 ? line : line.slice(Math.min(shift, line.length - line.trimStart().length))));
}

export function emitMiddleware(ir: Ir, sources: ReadonlyMap<string, string>, header: string): string {
  const writer = createCodeWriter().line(header).line();
  if (ir.middlewares.length === 0) return writer.line("export {};").toString();

  writer.line('import type { Middleware } from "./runtime/client.ts";');
  // Helpers a middleware imported from @sdkloom/core come from the vendored kit.
  const helpers = usedNames([...sources.values()].join("\n"), ["hmacSha256Base64", "hmacSha256Hex", "randomUUID"]);
  if (helpers.length > 0) writer.line(`import { ${helpers.join(", ")} } from "./runtime/helpers.ts";`);
  // Middleware may call the project's logic functions.
  const logic = usedNames([...sources.values()].join("\n"), (ir.logic ?? []).map((entry) => entry.name));
  if (logic.length > 0) writer.line(`import { ${logic.join(", ")} } from "./logic.ts";`);
  writer.line();
  for (const middleware of ir.middlewares) {
    const source = sources.get(middleware.name);
    if (source === undefined) throw new Error(`middleware ${middleware.name} has no source`);
    const lines = dedent(source.split("\n"));
    docComment(writer, memberDoc(middleware.doc, undefined));
    lines.forEach((line, index) => {
      const prefix = index === 0 ? `export const ${middleware.name}: Middleware<${configType(middleware)}> = ` : "";
      writer.line(`${prefix}${line}${index === lines.length - 1 ? ";" : ""}`);
    });
    writer.line();
  }
  return writer.toString();
}

/** logic.ts: each logic function as the author wrote it, typed and exported. */
export function emitLogic(ir: Ir, sources: ReadonlyMap<string, string>, header: string): string {
  const writer = createCodeWriter().line(header).line();
  const helpers = usedNames([...sources.values()].join("\n"), ["hmacSha256Base64", "hmacSha256Hex", "randomUUID"]);
  if (helpers.length > 0) writer.line(`import { ${helpers.join(", ")} } from "./runtime/helpers.ts";`).line();
  for (const logic of ir.logic ?? []) {
    const source = sources.get(logic.name);
    if (source === undefined) throw new Error(`logic function ${logic.name} has no source`);
    const lines = dedent(source.split("\n"));
    const input = `{ ${logic.input.map((field) => `readonly ${propertyKey(field.name)}: ${fieldType(field)}`).join("; ")} }`;
    docComment(writer, memberDoc(logic.doc, undefined));
    lines.forEach((line, index) => {
      const prefix = index === 0 ? `export const ${logic.name}: (input: ${input}) => ${tsType(logic.returns)} = ` : "";
      writer.line(`${prefix}${line}${index === lines.length - 1 ? ";" : ""}`);
    });
    writer.line();
  }
  return writer.toString();
}

function configValue(middleware: Middleware): string {
  if (middleware.config.length === 0) return "{}";
  const parts = middleware.config.map((field) =>
    field.optional
      ? `...(options.${field.name} === undefined ? {} : { ${propertyKey(field.name)}: options.${field.name} })`
      : `${propertyKey(field.name)}: options.${field.name}`,
  );
  return `{ ${parts.join(", ")} }`;
}

function entryExpr(ir: Ir, name: string): string {
  const middleware = ir.middlewares.find((candidate) => candidate.name === name);
  if (middleware === undefined) throw new Error(`unknown middleware ${name}`);
  return `entry(${quote(name)}, middleware.${name}, ${configValue(middleware)})`;
}

function emitOptions(writer: CodeWriter, ir: Ir): void {
  docComment(writer, [`Options for ${clientName(ir)}.`]);
  writer
    .line(`export interface ${ir.name}Options {`)
    .indent((body) => {
      configFields(ir).forEach((field) => {
        docComment(body, memberDoc(field.doc, field.deprecated));
        body.line(`readonly ${propertyKey(field.name)}${field.optional ? "?" : ""}: ${field.credential === true ? "Credential" : fieldType(field)};`);
      });
      docComment(body, [`Named server. Defaults to ${quote(ir.defaultServer)}.`]);
      body.line("readonly server?: ServerName;");
      docComment(body, ["Overrides the server URL, e.g. for a proxy or a local mock server."]);
      body.line("readonly baseUrl?: string;");
      docComment(body, ["Sends requests. Defaults to fetch()."]);
      body.line("readonly transport?: Transport;");
      docComment(body, ["TLS for the default transport on Node.js: extra trusted CA certificates, and a client certificate and key for mutual TLS (PEM text). Ignored when `transport` is set."]);
      body.line("readonly tls?: TlsOptions;");
      docComment(body, ["Per-request timeout in milliseconds. Defaults to 60000."]);
      body.line("readonly timeoutMs?: number;");
      docComment(body, ["The built-in retry policy (408, 429, 5xx, network errors and timeouts; POST and PATCH only with an idempotency key). Off by default; a call's options can replace it."]);
      body.line("readonly retry?: RetryPolicy;");
      docComment(body, ["Redirects followed per attempt. Defaults to 5; 0 turns following off. Credentials are never sent to another origin."]);
      body.line("readonly maxRedirects?: number;");
      docComment(body, ["Extra origins (scheme://host[:port]) a Link pagination URL may leave the base URL for. Same-origin is always allowed."]);
      body.line("readonly allowedPaginationOrigins?: readonly string[];");
      docComment(body, ["Your own middleware, run after the SDK's middleware and before the transport."]);
      body.line("readonly middleware?: readonly MiddlewareEntry[];");
      docComment(body, ["Receives the request lifecycle events (request.start, request.retry, request.end, request.error) and events emitted by middleware: one listener or a list. A listener that throws never breaks a call."]);
      body.line("readonly onEvent?: EventListener | readonly EventListener[];");
      docComment(body, ["Starts a span per call and sends its traceparent header, e.g. an adapter over OpenTelemetry. A tracer that throws never breaks a call."]);
      body.line("readonly tracer?: Tracer;");
      body.line("readonly clock?: Clock;");
      const versions = ir.apiVersions;
      if (versions !== undefined) {
        if (configFields(ir).some((field) => field.name === "apiVersion")) throw new Error("a middleware config field apiVersion collides with the apiVersion client option of apiVersions");
        docComment(body, [`The API version to use, sent as ${versions.header}. Defaults to ${quote(versions.values.at(-1) ?? "")}, the newest.`]);
        body.line(`readonly apiVersion?: ${versions.values.map(quote).join(" | ")};`);
      }
    })
    .line("}")
    .line();
}

function emitArgs(writer: CodeWriter, operation: Operation): void {
  if (!hasArgs(operation)) return;
  docComment(writer, [`Arguments of ${operation.name}.`]);
  writer
    .line(`export type ${argsName(operation)} = {`)
    .indent((body) => {
      operation.params.forEach((param) => {
        docComment(body, memberDoc(param.doc, undefined));
        body.line(`readonly ${propertyKey(param.name)}${param.optional ? "?" : ""}: ${tsType(param.type)};`);
      });
      if (operation.body !== undefined) body.line(`readonly body: ${bodyType(operation.body)};`);
    })
    .line("};")
    .line();
}

/** callOperation's type arguments when the operation has typed response headers (its result type is inferred from the spec otherwise). */
function rawGenerics(operation: Operation): string {
  return operation.responseHeaders === undefined ? "" : `<${operationResultType(operation)}, ${headersName(operation)}>`;
}

function emitSpec(writer: CodeWriter, operation: Operation, wired: ReadonlySet<string>): void {
  const result = resultKind(operation);
  writer
    .line(`const ${specName(operation)}: OperationSpec<${operationResultType(operation)}> = {`)
    .indent((body) => {
      body.line(`name: ${quote(operation.name)},`);
      body.line(`method: ${quote(operation.method)},`);
      body.line(`path: ${quote(operation.path)},`);
      body.line(`params: [${operation.params.map((param) => `{ name: ${quote(param.name)}, ${param.wire === undefined ? "" : `wire: ${quote(param.wire)}, `}in: ${quote(param.in)} }`).join(", ")}],`);
      const kind = requestKind(operation);
      if (kind !== undefined) body.line(`body: ${quote(kind)},`);
      if (operation.contentType !== undefined) body.line(`contentType: ${quote(operation.contentType)},`);
      if (operation.multipart !== undefined) {
        body.line(`parts: [${operation.multipart.map((part) => `{ name: ${quote(part.name)}, file: ${part.file}${part.optional ? ", optional: true" : ""}${part.contentType === undefined ? "" : `, contentType: ${quote(part.contentType)}`} }`).join(", ")}],`);
      }
      const encode = (kind === "json" || kind === "form") && operation.body !== undefined ? encoderFn(operation.body, wired) : undefined;
      if (encode !== undefined) body.line(`encode: ${encode},`);
      if (result !== undefined) body.line(`result: ${quote(result)},`);
      if (operation.accept !== undefined) body.line(`accept: ${quote(operation.accept)},`);
      if (operation.returnsOptional === true) body.line("optional: true,");
      if (operation.responseHeaders !== undefined) body.line(`headers: [${operation.responseHeaders.map(headerSpec).join(", ")}],`);
      if (result === "json" && operation.returns !== undefined) body.line(`decode: ${resultDecoder(operation, operation.returns)},`);
      if (operation.events !== undefined && !textEvents(operation.events)) body.line(`decodeEvent: ${decoderExpr(operation.events, `operations.${operation.name}.events`)},`);
      body.line("errors: {").indent((errors) =>
        operation.errors.forEach((error) =>
          errors.line(`${error.status}: (status, body, response) => new ${errorClassName(error.name)}(status, body, response, ${quote(error.name)}),`),
        ),
      );
      body.line("},");
      body.line(`use: [${operation.use.map(quote).join(", ")}],`);
      if (operation.skip !== undefined && operation.skip.length > 0) body.line(`skip: [${operation.skip.map(quote).join(", ")}],`);
      if (operation.since !== undefined) body.line(`since: ${quote(operation.since)},`);
    })
    .line("};")
    .line();
}

function operationDoc(operation: Operation): string[] {
  return [
    ...(operation.doc === undefined ? [] : [operation.doc, ""]),
    `HTTP: ${operation.method} ${operation.path}`,
    ...(operation.events === undefined ? [] : [`Server-sent events, read as they arrive: \`for await (const event of client.${operation.name}(…))\`.`]),
    ...(operation.since === undefined ? [] : [`Since API version ${operation.since}.`]),
    ...(operation.stability === "stable" ? [] : [`Stability: ${operation.stability}`]),
    ...operation.errors.map((error) => `@throws {${errorClassName(error.name)}} ${error.status}`),
    "@throws {ApiError} for any other non-2xx response",
    ...(operation.deprecated === undefined ? [] : [`@deprecated ${operation.deprecated}`]),
  ];
}

export function signature(operation: Operation): string {
  return hasArgs(operation) ? `args: ${argsName(operation)}, options?: CallOptions` : "options?: CallOptions";
}

/** Like Python's DeprecationWarning: deprecated operations warn once per process when first called. */
function emitDeprecationHelper(writer: CodeWriter): void {
  writer.line("const warnedDeprecated = new Set<string>();").line();
  docComment(writer, ["Warns once per operation that it is deprecated."]);
  writer.line("function warnDeprecated(operation: string, message: string): void {").indent((fn) => {
    fn.line("if (warnedDeprecated.has(operation)) return;");
    fn.line("warnedDeprecated.add(operation);");
    fn.line("console.warn(`${operation} is deprecated: ${message}`);");
  });
  writer.line("}").line();
}

function emitClass(writer: CodeWriter, ir: Ir, sdk: SdkIdentity): void {
  if (ir.operations.some((operation) => operation.deprecated !== undefined)) emitDeprecationHelper(writer);
  const opLevel = [...new Set(ir.operations.flatMap((operation) => operation.use))].sort();
  writer.line(`export interface ${ir.name}Raw {`).indent((body) =>
    ir.operations.forEach((operation) => body.line(`${operation.name}(${signature(operation)}): Promise<${rawType(operation)}>;`)),
  );
  writer.line("}").line();

  docComment(writer, memberDoc(ir.doc, undefined));
  writer.line(`export class ${clientName(ir)} {`).indent((body) => {
    docComment(body, ["The same operations, resolving to { data, response } so the HTTP status and headers are available."]);
    body.line(`readonly raw: ${ir.name}Raw;`).line();
    body.line("readonly #transport: Transport | undefined;").line();
    const waits = ir.operations.some((operation) => operation.wait !== undefined);
    if (waits) body.line("readonly #clock: Clock;").line();
    if (ir.operations.some((operation) => operation.paginate?.kind === "link")) body.line("readonly #runtime: ClientRuntime;").line();
    body.line(`constructor(options: ${ir.name}Options) {`).indent((ctor) => {
      ctor.line("const transport = options.transport ?? (options.tls === undefined ? fetchTransport() : nodeTransport(options.tls));");
      ctor.line("// Only a transport the client made is the client's to close.");
      ctor.line("this.#transport = options.transport === undefined ? transport : undefined;");
      if (ir.operations.length === 0) {
        ctor.line("this.raw = {};");
        return;
      }
      ctor.line("const clock = options.clock ?? systemClock;");
      if (waits) ctor.line("this.#clock = clock;");
      ctor.line("const runtime: ClientRuntime = {").indent((runtime) => {
        runtime.line("baseUrl: options.baseUrl ?? SERVERS[options.server ?? DEFAULT_SERVER],");
        runtime.line("transport,");
        runtime.line(`middleware: [${ir.use.map((name) => entryExpr(ir, name)).join(", ")}],`);
        runtime.line("registry: {").indent((registry) => opLevel.forEach((name) => registry.line(`${propertyKey(name)}: ${entryExpr(ir, name)},`)));
        runtime.line("},");
        runtime.line("userMiddleware: options.middleware ?? [],");
        runtime.line("clock,");
        runtime.line("state: createState(clock),");
        runtime.line("listeners: ([] as EventListener[]).concat(options.onEvent ?? []),");
        runtime.line("...(options.tracer === undefined ? {} : { tracer: options.tracer }),");
        runtime.line("timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,");
        runtime.line("...(options.retry === undefined ? {} : { retry: options.retry }),");
        runtime.line("...(options.maxRedirects === undefined ? {} : { maxRedirects: options.maxRedirects }),");
        runtime.line("allowedPaginationOrigins: options.allowedPaginationOrigins ?? [],");
        runtime.line(`sdk: { name: ${quote(sdk.name)}, version: ${quote(sdk.version)}, language: "typescript" },`);
        const versions = ir.apiVersions;
        if (versions !== undefined) {
          runtime.line(`apiVersion: { header: ${quote(versions.header)}, value: options.apiVersion ?? ${quote(versions.values.at(-1) ?? "")}, values: [${versions.values.map(quote).join(", ")}] },`);
        }
      });
      ctor.line("};");
      if (ir.operations.some((operation) => operation.paginate?.kind === "link")) ctor.line("this.#runtime = runtime;");
      ctor.line("this.raw = {").indent((raw) =>
        ir.operations.forEach((operation) =>
          raw.line(
            hasArgs(operation)
              ? `${operation.name}: (args, callOptions) => callOperation${rawGenerics(operation)}(runtime, ${specName(operation)}, args, callOptions),`
              : `${operation.name}: (callOptions) => callOperation${rawGenerics(operation)}(runtime, ${specName(operation)}, {}, callOptions),`,
          ),
        ),
      );
      ctor.line("};");
    });
    body.line("}");
    body.line();
    docComment(body, ["Releases what the client holds (the default transport's connections). A transport you passed in is yours to close."]);
    body.line("async close(): Promise<void> {").indent((method) => method.line("await this.#transport?.close?.();"));
    body.line("}");

    ir.operations.forEach((operation) => {
      body.line();
      docComment(body, operationDoc(operation));
      const call = `this.raw.${operation.name}(${hasArgs(operation) ? "args, options" : "options"})`;
      if (operation.events !== undefined) {
        // The request is sent when iteration starts; events arrive as the server sends them.
        body.line(`async *${operation.name}(${signature(operation)}): AsyncGenerator<ServerSentEvent<${tsType(operation.events)}>, void, undefined> {`).indent((method) => {
          if (operation.deprecated !== undefined) method.line(`warnDeprecated(${quote(operation.name)}, ${quote(operation.deprecated)});`);
          method.line(`yield* (await ${call}).data;`);
        });
        body.line("}");
        return;
      }
      body.line(`async ${operation.name}(${signature(operation)}): Promise<${returnType(operation)}> {`).indent((method) => {
        if (operation.deprecated !== undefined) method.line(`warnDeprecated(${quote(operation.name)}, ${quote(operation.deprecated)});`);
        method.line(returnType(operation) === "void" ? `await ${call};` : `return (await ${call}).data;`);
      });
      body.line("}");
      if (operation.paginate !== undefined) emitIterator(body, ir, operation, operation.paginate);
      if (operation.wait !== undefined) emitWait(body, ir, operation, operation.wait);
    });
  });
  writer.line("}");
}

/** The next call's arguments: `params` with the cursor set, as a query parameter or in a (nested) body field, copying every object on the way. */
function withCursor(paginate: Extract<Pagination, { kind: "cursor" }>, params: string): string {
  const path = bodyCursorPath(paginate);
  if (path === undefined) return `{ ...${params}, ${propertyKey(paginate.param)}: cursor }`;
  const nest = (prefix: string, rest: readonly string[]): string => {
    const [name, ...tail] = rest as [string, ...string[]];
    const current = `${prefix}${/^[A-Za-z_$][\w$]*$/.test(name) ? `.${name}` : `[${quote(name)}]`}`;
    return `{ ...${prefix}, ${propertyKey(name)}: ${tail.length === 0 ? "cursor" : nest(current, tail)} }`;
  };
  return `{ ...${params}, body: ${nest(`${params}.body`, path)} }`;
}

/** <name>All: every item of every page, fetched as the caller iterates (kit block pagination.iterate). */
function emitIterator(writer: CodeWriter, ir: Ir, operation: Operation, paginate: Pagination): void {
  const { item, field } = pagedItems(ir, operation);
  const read = (object: string, name: string): string => `${object}[${quote(name)}]`;
  const args = argsName(operation);
  writer.line();
  docComment(writer, [`Every item of every ${operation.name} page, fetched as you iterate: \`for await (const item of client.${operation.name}All(…))\`.`]);
  writer.line(`${operation.name}All(${signature(operation)}): AsyncGenerator<${tsType(item)}, void, undefined> {`).indent((method) => {
    if (paginate.kind === "link") {
      // The Link header names the next page: the same operation is called with that URL.
      const call = (callOptions: string): string => (hasArgs(operation) ? `this.raw.${operation.name}(args, ${callOptions})` : `this.raw.${operation.name}(${callOptions})`);
      method.line("return paginate(").indent((inner) => {
        inner.line("{} as { readonly url?: string },");
        inner.line(`(state) => ${call("state.url === undefined ? options : { ...options, url: state.url }")},`);
        inner.line(`(page) => ${field === undefined ? "page.data" : read("page.data", field)},`);
        inner.line('(_state, page) => {').indent((fn) => {
          fn.line('const url = nextLink(page.response.header("link"));');
          fn.line("return url === undefined ? undefined : { url: resolvePageUrl(options?.baseUrl ?? this.#runtime.baseUrl, url, this.#runtime.allowedPaginationOrigins ?? []) };");
        });
        inner.line("},");
      });
      method.line(");");
      return;
    }
    method.line("return paginate(").indent((call) => {
      call.line(hasArgs(operation) ? "args," : "{},");
      call.line(hasArgs(operation) ? `(params: ${args}) => this.${operation.name}(params, options),` : `() => this.${operation.name}(options),`);
      call.line(`(page) => ${read("page", paginate.items)},`);
      if (paginate.kind === "after") {
        call.line("(params, page, items) => {").indent((fn) => {
          fn.line(`if (!${read("page", paginate.more)} || items.length === 0) return undefined;`);
          fn.line(`return { ...params, ${propertyKey(paginate.param)}: ${read("items[items.length - 1]", paginate.id)} };`);
        });
        call.line("},");
      } else if (paginate.kind === "cursor") {
        call.line("(params, page) => {").indent((fn) => {
          fn.line(`const cursor = ${read("page", paginate.next)};`);
          fn.line(`return cursor === undefined || cursor === null || cursor === "" ? undefined : ${withCursor(paginate, "params")};`);
        });
        call.line("},");
      } else {
        const short = paginate.limit === undefined ? "" : ` || items.length < (${read("params", paginate.limit)} ?? 0)`;
        call.line(`(params, _page, items) => (items.length === 0${short} ? undefined : { ...params, ${propertyKey(paginate.param)}: (${read("params", paginate.param)} ?? 0) + items.length }),`);
      }
    });
    method.line(");");
  });
  writer.line("}");
}

function read(object: string, name: string): string {
  return `${object}[${quote(name)}]`;
}

/** <name>AndWait: starts the work, then polls until it is done (kit block lro.wait). */
function emitWait(writer: CodeWriter, ir: Ir, operation: Operation, wait: Wait): void {
  const poll = ir.operations.find((candidate) => candidate.name === wait.poll);
  if (poll === undefined) throw new Error(`operations.${operation.name}.wait: no operation ${wait.poll}`);
  const retained = new Set(retainedPollParams(operation, poll, wait).map((param) => param.name));
  const pollArgs = poll.params
    .filter((param) => param.name === wait.param || retained.has(param.name))
    .map((param) => {
      if (param.name === wait.param) return `${propertyKey(param.name)}: ${read("current", wait.from)}`;
      const value = read("args", param.name);
      return param.optional ? `...(${value} === undefined ? {} : { ${propertyKey(param.name)}: ${value} })` : `${propertyKey(param.name)}: ${value}`;
    });
  writer.line();
  docComment(writer, [
    `${operation.name}, then ${wait.poll} every ${wait.intervalMs} ms until ${wait.field} is ${wait.done.join(" or ")}; the finished result.`,
    `@throws {WaitTimeoutError} when the work is not done within ${wait.timeoutMs} ms`,
  ]);
  writer.line(`async ${operation.name}AndWait(${signature(operation)}): Promise<${returnType(operation)}> {`).indent((method) => {
    method.line(`const first = await this.${operation.name}(${hasArgs(operation) ? "args, options" : "options"});`);
    method.line(`const done: readonly string[] = [${wait.done.map(quote).join(", ")}];`);
    method.line("return waitUntil(").indent((call) => {
      call.line("first,");
      call.line(`(current) => this.${wait.poll}({ ${pollArgs.join(", ")} }, options),`);
      call.line(`(current) => done.includes(${read("current", wait.field)}),`);
      call.line("this.#clock,");
      call.line(`${wait.intervalMs},`);
      call.line(`${wait.timeoutMs},`);
    });
    method.line(");");
  });
  writer.line("}");
}

const RUNTIME_IMPORTS: readonly (readonly [string, readonly string[], readonly string[]])[] = [
  ["./runtime/client.ts", ["callOperation", "entry"], ["CallOptions", "ClientRuntime", "Credential", "MiddlewareEntry", "OperationSpec", "RawResult"]],
  ["./runtime/context.ts", ["createState", "systemClock"], ["Clock", "EventListener"]],
  ["./runtime/observe.ts", [], ["Tracer"]],
  ["./runtime/resilience.ts", [], ["RetryPolicy"]],
  ["./runtime/transport.ts", ["fetchTransport"], ["Transport"]],
  ["./runtime/transport-node.ts", ["nodeTransport"], ["TlsOptions"]],
  ["./runtime/models.ts", MODEL_HELPERS, []],
  ["./runtime/pagination.ts", ["nextLink", "paginate", "resolvePageUrl"], []],
  ["./runtime/sse.ts", [], ["ServerSentEvent"]],
  ["./runtime/wait.ts", ["waitUntil"], []],
  ["./runtime/multipart.ts", [], ["MultipartForm"]],
];

/** Identity of the generated SDK, shown to middleware as ctx.sdk. */
export interface SdkIdentity {
  readonly name: string;
  readonly version: string;
}

export function emitClient(ir: Ir, header: string, sdk: SdkIdentity): string {
  const body = createCodeWriter();
  body.line("export const SERVERS = {").indent((servers) => ir.servers.forEach((server) => servers.line(`${propertyKey(server.name)}: ${quote(server.url)},`)));
  body.line("} as const;").line();
  body.line("export type ServerName = keyof typeof SERVERS;").line();
  body.line(`const DEFAULT_SERVER: ServerName = ${quote(ir.defaultServer)};`);
  body.line("const DEFAULT_TIMEOUT_MS = 60_000;").line();
  emitOptions(body, ir);
  ir.operations.forEach((operation) => emitArgs(body, operation));
  ir.operations.forEach((operation) => emitHeaders(body, operation));
  const wired = wireTypes(ir);
  ir.operations.forEach((operation) => emitSpec(body, operation, wired));
  emitClass(body, ir, sdk);
  const text = body.toString();

  const writer = createCodeWriter().line(header).line();
  RUNTIME_IMPORTS.forEach(([from, values, types]) => importLine(writer, from, usedNames(text, values), usedNames(text, types)));
  const typeNames = ir.types.map((named) => named.name);
  importLine(writer, "./models.ts", usedNames(text, typeNames.flatMap((name) => [`decode${name}`, `encode${name}`])), usedNames(text, typeNames));
  const errorNames = [...new Set(ir.operations.flatMap((operation) => operation.errors.map((error) => errorClassName(error.name))))].sort();
  importLine(writer, "./errors.ts", usedNames(text, errorNames), []);
  if (ir.middlewares.length > 0 && text.includes("middleware.")) writer.line('import * as middleware from "./middleware.ts";');
  writer.line();
  text.split("\n").forEach((line) => writer.line(line));
  return writer.toString();
}
