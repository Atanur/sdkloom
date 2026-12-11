// <Name>Client: builder, one method per operation, a raw() view and one <Operation>Params class per operation with non-path parameters.

import type { CodeWriter } from "@sdkloom/codegen";
import { bodyCursorPath, holdsSecret, pagedItems, paramWireName, retainedPollParams, textResult, type Field, type Ir, type Operation, type Pagination, type Param, type TypeNode, type Wait } from "@sdkloom/ir";
import { javaName } from "@sdkloom/transpile";
import { deprecatedTags, exceptionName, fileStart, MODEL_IMPORTS } from "./emit-models.ts";
import { camel, decoder, encoder, javadoc, javaType, nullableDecoder, pascal, str } from "./names.ts";

export function clientName(ir: Ir): string {
  return `${ir.name}Client`;
}

const BUILDER_OPTIONS = ["server", "baseUrl", "transport", "timeoutMs", "retry", "maxRedirects", "middleware", "onEvent", "onEvents", "tracer", "clock", "proxy", "sslContext", "allowPaginationOrigin", "build"];

export function configFields(ir: Ir): Field[] {
  const fields = new Map<string, Field>();
  for (const middleware of ir.middlewares) {
    for (const item of middleware.config) {
      if (BUILDER_OPTIONS.includes(camel(item.name))) throw new Error(`config field ${item.name} of middleware ${middleware.name} collides with a client option`);
      if (!fields.has(item.name)) fields.set(item.name, item);
    }
  }
  return [...fields.values()];
}

const OPTIONS_PARAM = "CallOptions options";
const NO_OPTIONS = "CallOptions.none()";
const OPTIONS_TAG = "@param options the timeout, headers, retry policy, idempotency key and cancellation of this call; CallOptions.none() for the client's settings";

/** Joins the non-empty parts of an argument or parameter list. */
function list(...parts: readonly string[]): string {
  return parts.filter((part) => part !== "").join(", ");
}

type Kind = "json" | "bytes" | "stream" | "multipart";

function kind(node: TypeNode | undefined): Kind | undefined {
  if (node === undefined) return undefined;
  return node.kind === "primitive" && (node.name === "bytes" || node.name === "stream" || node.name === "multipart") ? node.name : "json";
}

/** What a successful response is read as: the kind of the returned type, or text for a result with a non-JSON media type. */
export function resultKind(operation: Operation): Kind | "text" | undefined {
  if (operation.returns === undefined) return undefined;
  return textResult(operation) ? "text" : kind(operation.returns);
}

/** The Java type of an operation's result: Void for none, String for text, Optional of the type when it may be absent. */
export function resultType(operation: Operation): string {
  if (operation.events !== undefined) return `EventStream<${javaType(operation.events, `operations.${operation.name}.events`)}>`;
  if (operation.returns === undefined) return "Void";
  const type = textResult(operation) ? "String" : javaType(operation.returns, `operations.${operation.name}.returns`);
  return operation.returnsOptional === true ? `Optional<${type}>` : type;
}

/** An event stream whose data stays text: no decoder, the data is a String. */
function textEvents(node: TypeNode): boolean {
  return node.kind === "primitive" && node.name === "string";
}

function namedParams(operation: Operation): Param[] {
  return operation.params.filter((param) => param.in !== "path");
}

export function paramsClass(operation: Operation): string {
  return `${pascal(operation.name)}Params`;
}

function specName(operation: Operation): string {
  return camel(operation.name).replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/_$/, "").toUpperCase();
}

interface Signature {
  readonly params: string;
  readonly args: string;
}

/** Client methods besides the operations; an operation with one of these names would not compile. */
const CLIENT_METHODS = ["raw", "builder", "equals", "hashCode", "toString", "getClass", "wait", "notify", "notifyAll"];

/** Fails generation for operation and parameter names that would not compile. */
export function checkOperationNames(ir: Ir): void {
  for (const operation of ir.operations) {
    const name = camel(operation.name);
    if (CLIENT_METHODS.includes(name)) throw new Error(`operation ${name} collides with ${clientName(ir)}.${name}(); rename the operation`);
    for (const param of operation.params.filter((candidate) => candidate.in === "path")) {
      const java = camel(param.name);
      if (java === "body" || java === "params" || java === "options") throw new Error(`operations.${operation.name}: path parameter ${param.name} collides with the ${java} argument; rename it`);
    }
  }
}

/** Path parameters, then the body, then the optional Params object. */
function signature(operation: Operation, withParams: boolean): Signature {
  const path = operation.params.filter((param) => param.in === "path");
  const params = [
    ...path.map((param) => `${javaType(param.type, `operations.${operation.name}.params.${param.name}`)} ${camel(param.name)}`),
    ...(operation.body === undefined ? [] : [`${javaType(operation.body, `operations.${operation.name}.body`)} body`]),
    ...(withParams ? [`${paramsClass(operation)} params`] : []),
  ];
  const args = [...path.map((param) => camel(param.name)), ...(operation.body === undefined ? [] : ["body"])];
  return { params: params.join(", "), args: args.join(", ") };
}

function hasRequiredNamed(operation: Operation): boolean {
  return namedParams(operation).some((param) => !param.optional);
}

function emitSpec(writer: CodeWriter, ir: Ir, operation: Operation): void {
  const result = operation.events === undefined ? resultKind(operation) : "events";
  const chain = [
    `OperationSpec.builder(${str(operation.name)}, ${str(operation.method)}, ${str(operation.path)})`,
    ...operation.params.map((param) => `.param(${str(paramWireName(param))}, ${str(param.in)})`),
    ...(operation.body === undefined ? [] : [`.body(${str(operation.form === true ? "form" : (kind(operation.body) ?? "json"))})`]),
    ...(operation.contentType === undefined ? [] : [`.contentType(${str(operation.contentType)})`]),
    ...(operation.multipart ?? []).map((part) => `.part(${str(part.name)}, ${part.file}, ${part.optional}, ${part.contentType === undefined ? "null" : str(part.contentType)})`),
    ...(result === undefined ? [] : [`.result(${str(result)})`]),
    ...(operation.accept === undefined ? [] : [`.accept(${str(operation.accept)})`]),
    ...(operation.returnsOptional === true ? [".optional()"] : []),
    ...(result === "json" && operation.returns !== undefined ? [`.decode(${(operation.returnsNullable === true ? nullableDecoder : decoder)(ir, operation.returns, `operations.${operation.name}.returns`)})`] : []),
    ...(operation.events !== undefined && !textEvents(operation.events) ? [`.decode(${decoder(ir, operation.events, `operations.${operation.name}.events`)})`] : []),
    ...operation.errors.map((error) => `.error(${error.status}, ${exceptionName(error.name)}::new)`),
    ...operation.use.map((name) => `.use(${str(name)})`),
    ...(operation.skip ?? []).map((name) => `.skip(${str(name)})`),
    ...(operation.since === undefined ? [] : [`.since(${str(operation.since)})`]),
    ".build();",
  ];
  writer.line(`private static final OperationSpec ${specName(operation)} = ${chain[0] ?? ""}`).indent((body) => chain.slice(1).forEach((part) => body.line(part)));
}

/** <Name>Headers: the response headers an operation declares, typed, read from any response of the operation. */
export function emitHeaders(operation: Operation, header: string, pkg: string): string {
  const name = `${pascal(operation.name)}Headers`;
  const headers = operation.responseHeaders ?? [];
  const writer = fileStart(header, pkg, [...MODEL_IMPORTS, `${pkg}.runtime.HttpResponse`, `${pkg}.runtime.ResponseHeaders`]);
  javadoc(writer, [`The response headers of ${operation.name}, converted to their types.`, "A required header the response lacks is a DecodeException; an optional one is an empty Optional."]);
  writer.line(`public final class ${name} {`).indent((body) => {
    const typeOf = (item: (typeof headers)[number]): string => javaType(item.type, `operations.${operation.name}.responseHeaders.${item.name}`);
    headers.forEach((item) => body.line(`private final ${item.optional ? `Optional<${typeOf(item)}>` : typeOf(item)} ${camel(item.name)};`));
    body.line().line(`private ${name}(HttpResponse response) {`).indent((fn) =>
      headers.forEach((item) => {
        const primitive = item.type.kind === "primitive" ? item.type.name : "string";
        const reader = primitive === "int" || primitive === "int64" ? "Integer" : primitive === "number" ? "Number" : primitive === "bool" ? "Bool" : primitive === "decimal" ? "Decimal" : "Text";
        const call = item.optional ? `ResponseHeaders.optional${reader}` : `ResponseHeaders.${reader.charAt(0).toLowerCase()}${reader.slice(1)}`;
        fn.line(`this.${camel(item.name)} = ${call}(response, ${str(item.wire ?? item.name)});`);
      }),
    );
    body.line("}");
    body.line();
    javadoc(body, [`Reads the headers from a response of ${operation.name}, e.g. the response() of its raw result.`]);
    body.line(`public static ${name} from(HttpResponse response) {`).indent((fn) => fn.line(`return new ${name}(response);`)).line("}");
    headers.forEach((item) => {
      body.line();
      javadoc(body, [`${item.doc ?? item.name} (header "${item.wire ?? item.name}").`]);
      body.line(`public ${item.optional ? `Optional<${typeOf(item)}>` : typeOf(item)} ${camel(item.name)}() {`).indent((fn) => fn.line(`return ${camel(item.name)};`)).line("}");
    });
  });
  return writer.line("}").toString();
}

function operationDoc(operation: Operation): string[] {
  return [
    operation.doc ?? operation.name,
    "",
    `HTTP: ${operation.method} ${operation.path}`,
    ...(operation.since === undefined ? [] : [`Since API version ${operation.since}.`]),
    ...(operation.events === undefined ? [] : ["Server-sent events, read as they arrive: for (ServerSentEvent<...> event : client.op(...)). The request is sent when iteration starts; close the stream to stop early."]),
    ...(operation.stability === "stable" ? [] : [`Stability: ${operation.stability}`]),
    ...operation.errors.map((error) => `Throws ${exceptionName(error.name)} for HTTP ${error.status}.`),
    "Throws ApiException for any other non-2xx response and TransportException when no response arrives.",
  ];
}

function emitRawMethods(body: CodeWriter, ir: Ir, operation: Operation): void {
  const result = `RawResult<${resultType(operation)}>`;
  const named = namedParams(operation);
  const tags = deprecatedTags(operation.deprecated);
  const name = camel(operation.name);
  const params = named.length > 0 ? "params" : "";
  const link = operation.paginate?.kind === "link";
  /** One public method; with options it also documents the options argument. */
  const method = (declaration: string, doc: string, withOptions: boolean, impl: (fn: CodeWriter) => void): void => {
    body.line();
    javadoc(body, [doc], withOptions ? [...tags, OPTIONS_TAG] : tags);
    if (tags.length > 0) body.line("@Deprecated");
    body.line(`public ${result} ${declaration} {`).indent(impl).line("}");
  };
  const doc = `${operation.name} with the HTTP response.`;
  if (named.length > 0 && !hasRequiredNamed(operation)) {
    const short = signature(operation, false);
    const empty = `${paramsClass(operation)}.builder().build()`;
    method(`${name}(${short.params})`, doc, false, (fn) => fn.line(`return ${name}(${list(short.args, empty)});`));
    method(`${name}(${list(short.params, OPTIONS_PARAM)})`, doc, true, (fn) => fn.line(`return ${name}(${list(short.args, empty, "options")});`));
  }
  const full = signature(operation, named.length > 0);
  if (link) {
    // The iterator calls the operation again at the URL the Link header named.
    method(`${name}(${full.params})`, doc, false, (fn) => fn.line(`return ${name}At(${list(full.args, params, "null", NO_OPTIONS)});`));
    method(`${name}(${list(full.params, OPTIONS_PARAM)})`, doc, true, (fn) => fn.line(`return ${name}At(${list(full.args, params, "null", "options")});`));
    const atDoc = `${operation.name} at url instead of the URL its path and query make (the next page a Link header named), with the HTTP response.`;
    method(`${name}At(${list(full.params, "String url")})`, atDoc, false, (fn) => fn.line(`return ${name}At(${list(full.args, params, "url", NO_OPTIONS)});`));
  } else {
    method(`${name}(${full.params})`, doc, false, (fn) => fn.line(`return ${name}(${list(full.args, params, NO_OPTIONS)});`));
  }
  const atDeclaration = link ? `${name}At(${list(full.params, "String url", OPTIONS_PARAM)})` : `${name}(${list(full.params, OPTIONS_PARAM)})`;
  method(atDeclaration, link ? `${operation.name} at url instead of the URL its path and query make (the next page a Link header named), with the HTTP response.` : doc, true, (fn) => {
    fn.line("Map<String, Object> args$ = new HashMap<>();");
    operation.params.filter((param) => param.in === "path").forEach((param) => fn.line(`args$.put(${str(paramWireName(param))}, ${camel(param.name)});`));
    named.forEach((param) => fn.line(`args$.put(${str(paramWireName(param))}, params.${camel(param.name)}());`));
    if (operation.body !== undefined) {
      const encoded = kind(operation.body) === "json" ? encoder(ir, operation.body, "body") : "body";
      fn.line(`args$.put("body", body == null ? null : ${encoded});`);
    }
    fn.line(`return ${clientName(ir)}.this.runtime.call(${specName(operation)}, args$, ${link ? "url" : "null"}, options);`);
  });
}

function emitMethods(body: CodeWriter, operation: Operation): void {
  const type = resultType(operation);
  const returns = type === "Void" ? "void" : type;
  const named = namedParams(operation);
  const tags = deprecatedTags(operation.deprecated);
  const variants = named.length > 0 && !hasRequiredNamed(operation) ? [false, true] : [named.length > 0];
  for (const withParams of variants) {
    for (const withOptions of [false, true]) {
      const sig = signature(operation, withParams);
      const call = `raw.${camel(operation.name)}(${list(sig.args, withParams ? "params" : "", withOptions ? "options" : "")})`;
      body.line();
      javadoc(body, operationDoc(operation), withOptions ? [...tags, OPTIONS_TAG] : tags);
      if (tags.length > 0) body.line("@Deprecated");
      const read = operation.events !== undefined ? `return EventStream.lazy(() -> ${call}.data());` : returns === "void" ? `${call};` : `return ${call}.data();`;
      body.line(`public ${returns} ${camel(operation.name)}(${list(sig.params, withOptions ? OPTIONS_PARAM : "")}) {`).indent((fn) => fn.line(read)).line("}");
    }
  }
}

/** <name>AndWait: starts the work, then polls until it is done (kit block lro.wait). */
function emitWait(body: CodeWriter, ir: Ir, operation: Operation, wait: Wait): void {
  const type = resultType(operation);
  const poll = ir.operations.find((candidate) => candidate.name === wait.poll);
  if (poll === undefined) throw new Error(`operations.${operation.name}.wait: no operation ${wait.poll}`);
  const retained = retainedPollParams(operation, poll, wait);
  const taken = retained.find((param) => ["first", "current", "params"].includes(camel(param.name)));
  if (taken !== undefined) throw new Error(`operations.${operation.name}.wait: parameter ${taken.name} would shadow a variable of ${camel(operation.name)}AndWait; rename it`);
  const named = namedParams(operation);
  const variants = named.length > 0 && !hasRequiredNamed(operation) ? [false, true] : [named.length > 0];
  for (const withParams of variants) {
    const sig = signature(operation, withParams);
    const args = list(sig.args, withParams ? "params" : "");
    const waitDoc = `${operation.name}, then ${wait.poll} every ${wait.intervalMs} ms until ${wait.field} is ${wait.done.join(" or ")}; the finished result. A cancelled call stops the wait.`;
    const throwsTag = `@throws Waits.WaitTimeoutException when the work is not done within ${wait.timeoutMs} ms`;
    body.line();
    javadoc(body, [waitDoc], [throwsTag]);
    body.line(`public ${type} ${camel(operation.name)}AndWait(${sig.params}) {`).indent((fn) => fn.line(`return ${camel(operation.name)}AndWait(${list(args, NO_OPTIONS)});`)).line("}");
    body.line();
    javadoc(body, [waitDoc], [throwsTag, OPTIONS_TAG]);
    // The poll operation's path parameters in its own order (the id from the result, the rest from this call's arguments), then its query and header parameters.
    const pollPath = poll.params.filter((param) => param.in === "path").map((param) => (param.name === wait.param ? `current.${camel(wait.from)}()` : camel(param.name)));
    const pollNamed = retained.filter((param) => param.in !== "path");
    const pollParams = withParams && pollNamed.length > 0 ? [`${paramsClass(poll)}.builder()${pollNamed.map((param) => `.${camel(param.name)}(params.${camel(param.name)}())`).join("")}.build()`] : [];
    const pollCall = `${camel(wait.poll)}(${list(...pollPath, ...pollParams, "options")})`;
    body.line(`public ${type} ${camel(operation.name)}AndWait(${list(sig.params, OPTIONS_PARAM)}) {`).indent((fn) => {
      fn.line(`${type} first = ${camel(operation.name)}(${list(args, "options")});`);
      fn.line(`return Waits.until(first, (${type} current) -> ${pollCall}, (${type} current) -> java.util.Arrays.asList(${wait.done.map(str).join(", ")}).contains(current.${camel(wait.field)}()), runtime.clock(), ${wait.intervalMs}L, ${wait.timeoutMs}L, options.cancellation());`);
    });
    body.line("}");
  }
}

/** <name>All: every item of every page, fetched as the caller iterates (kit block pagination.iterate). */
/** The next state: `current` (the params, or the request body for a cursor in the body) rebuilt with the cursor set; each model on the way is rebuilt through its builder. */
function setCursor(paginate: Extract<Pagination, { kind: "cursor" }>): string {
  const path = bodyCursorPath(paginate);
  if (path === undefined) return `current.toBuilder().${camel(paginate.param)}(cursor).build()`;
  const nest = (prefix: string, rest: readonly string[]): string => {
    const [name, ...tail] = rest as [string, ...string[]];
    return `${prefix}.toBuilder().${camel(name)}(${tail.length === 0 ? "cursor" : nest(`${prefix}.${camel(name)}()`, tail)}).build()`;
  };
  return nest("current", path);
}

function emitIterator(body: CodeWriter, ir: Ir, operation: Operation, paginate: Pagination): void {
  const { item: itemNode, field: itemsField } = pagedItems(ir, operation);
  const returns = operation.returns;
  const page = returns?.kind === "ref" ? ir.types.find((named) => named.name === returns.name) : undefined;
  const fields = page?.type.kind === "object" ? page.type.fields : [];
  const item = javaType(itemNode, `operations.${operation.name}.paginate`);
  const pageType = returns === undefined ? "Void" : javaType(returns, `operations.${operation.name}.returns`);
  const params = paramsClass(operation);
  const name = `${camel(operation.name)}All`;
  const full = signature(operation, namedParams(operation).length > 0);
  const call = (args: string): string => `${camel(operation.name)}(${list(full.args, args, "options")})`;
  const next = (state: string): string => {
    if (paginate.kind === "link") return "";
    if (paginate.kind === "after") {
      return `(${params} current, ${pageType} page, List<${item}> items) -> !page.${camel(paginate.more)}() || items.isEmpty() ? null : current.toBuilder().${camel(paginate.param)}(items.get(items.size() - 1).${camel(paginate.id)}()).build()`;
    }
    if (paginate.kind === "cursor") {
      const nextField = fields.find((entry) => entry.name === paginate.next);
      const read = nextField?.optional === true ? `page.${camel(paginate.next)}().orElse(null)` : `page.${camel(paginate.next)}()`;
      return `(${state} current, ${pageType} page, List<${item}> items) -> {\n    String cursor = ${read};\n    return cursor == null || cursor.isEmpty() ? null : ${setCursor(paginate)};\n}`;
    }
    const limit = paginate.limit === undefined ? "" : ` || (current.${camel(paginate.limit)}() != null && items.size() < current.${camel(paginate.limit)}())`;
    const offset = `current.${camel(paginate.param)}()`;
    return `(${params} current, ${pageType} page, List<${item}> items) -> items.isEmpty()${limit} ? null : current.toBuilder().${camel(paginate.param)}((${offset} == null ? 0L : ${offset}) + items.size()).build()`;
  };
  const doc = [`Every item of every ${operation.name} page, fetched as you iterate: for (${item} item : client.${name}(...)) { ... }.`];
  if (namedParams(operation).length > 0 && !hasRequiredNamed(operation)) {
    const short = signature(operation, false);
    body.line();
    javadoc(body, doc);
    body.line(`public Iterable<${item}> ${name}(${short.params}) {`).indent((fn) => fn.line(`return ${name}(${list(short.args, `${params}.builder().build()`)});`)).line("}");
    body.line();
    javadoc(body, doc, [OPTIONS_TAG]);
    body.line(`public Iterable<${item}> ${name}(${list(short.params, OPTIONS_PARAM)}) {`).indent((fn) => fn.line(`return ${name}(${list(short.args, `${params}.builder().build()`, "options")});`)).line("}");
  }
  body.line();
  javadoc(body, doc);
  body.line(`public Iterable<${item}> ${name}(${full.params}) {`).indent((fn) => fn.line(`return ${name}(${list(full.args, namedParams(operation).length > 0 ? "params" : "", NO_OPTIONS)});`)).line("}");
  body.line();
  javadoc(body, doc, [OPTIONS_TAG]);
  body.line(`public Iterable<${item}> ${name}(${list(full.params, OPTIONS_PARAM)}) {`).indent((fn) => {
    if (paginate.kind === "link") {
      // The Link header names the next page: the same operation is called at that URL.
      const raw = `RawResult<${pageType}>`;
      const at = (url: string): string => `raw.${camel(operation.name)}At(${list(full.args, namedParams(operation).length > 0 ? "params" : "", url, "options")})`;
      fn.line("return Pages.iterate(").indent((args) => {
        args.line("java.util.Optional.<String>empty(),");
        args.line(`(java.util.Optional<String> url) -> ${at("url.map(runtime::pageUrl).orElse(null)")},`);
        args.line(`(${raw} page) -> page.data()${itemsField === undefined ? "" : `.${camel(itemsField)}()`},`);
        args.line(`(java.util.Optional<String> url, ${raw} page, List<${item}> items) -> {`).indent((inner) => {
          inner.line('String next = Links.next(page.response().header("link"));');
          inner.line("return next == null ? null : java.util.Optional.of(next);");
        });
        args.line("});");
      });
      return;
    }
    // A cursor in the body walks the request body; any other cursor walks the query and header parameters.
    const inBody = paginate.kind === "cursor" && bodyCursorPath(paginate) !== undefined;
    const state = inBody && operation.body !== undefined ? { type: javaType(operation.body, `operations.${operation.name}.body`), first: "body", fetch: call("current") } : { type: params, first: "params", fetch: call("current") };
    if (inBody) {
      const path = operation.params.filter((param) => param.in === "path").map((param) => camel(param.name));
      state.fetch = `${camel(operation.name)}(${list(...path, "current", namedParams(operation).length > 0 ? "params" : "", "options")})`;
    }
    fn.line("return Pages.iterate(").indent((args) => {
      args.line(`${state.first},`);
      args.line(`(${state.type} current) -> ${state.fetch},`);
      args.line(`(${pageType} page) -> page.${camel(itemsField ?? "")}(),`);
      next(state.type)
        .split("\n")
        .forEach((line, index, all) => args.line(index === all.length - 1 ? `${line});` : line));
    });
  });
  body.line("}");
}

export function configType(item: Field): string {
  return item.credential === true ? "Credential" : javaType(item.type, `config.${item.name}`);
}

function entryFor(ir: Ir, name: string, native: ReadonlySet<string>): string {
  const middleware = ir.middlewares.find((candidate) => candidate.name === name);
  if (middleware === undefined) throw new Error(`unknown middleware ${name}`);
  const pairs = middleware.config.flatMap((item) => [str(item.name), `builder.${camel(item.name)}`]);
  return `MiddlewareEntry.of(${str(name)}, ${native.has(name) ? "Middlewares" : "TranspiledMiddlewares"}::${javaName(name)}, config$(${pairs.join(", ")}))`;
}

function emitBuilder(writer: CodeWriter, ir: Ir, client: string): void {
  const config = configFields(ir);
  javadoc(writer, [`Configures a ${client}.`]);
  writer.line("public static final class Builder {").indent((body) => {
    config.forEach((item) => body.line(`private ${configType(item)} ${camel(item.name)};`));
    body.line("private String server = DEFAULT_SERVER;");
    body.line("private String baseUrl;").line("private Transport transport;").line("private Long timeoutMs = DEFAULT_TIMEOUT_MS;");
    body.line("private RetryPolicy retry = RetryPolicy.defaults();").line("private int maxRedirects = DEFAULT_MAX_REDIRECTS;");
    body.line("private final List<MiddlewareEntry> middleware = new ArrayList<>();").line("private final List<EventListener> listeners = new ArrayList<>();").line("private Observe.Tracer tracer;");
    body.line("private Clock clock;").line("private ProxySelector proxy;").line("private SSLContext sslContext;").line("private final List<String> allowedPaginationOrigins = new ArrayList<>();");
    const versions = ir.apiVersions;
    if (versions !== undefined) {
      if (config.some((item) => camel(item.name) === "apiVersion")) throw new Error("a middleware config field apiVersion collides with the apiVersion client option of apiVersions");
      body.line(`private String apiVersion = ${str(versions.values.at(-1) ?? "")};`);
    }
    body.line();
    body.line("private Builder() {").line("}");
    const setter = (name: string, type: string, doc: string, assign: string): void => {
      body.line();
      javadoc(body, [doc]);
      body.line(`public Builder ${name}(${type} value) {`).indent((fn) => fn.line(assign).line("return this;")).line("}");
    };
    // Builder holds the middleware configuration, API keys among it; its toString shows secrets as [REDACTED].
    body.line();
    javadoc(body, ["The options set so far; secrets show as [REDACTED]."]);
    body.line("@Override").line("public String toString() {").indent((fn) => {
      const shown = [
        ...config.map((item) => [camel(item.name), holdsSecret(item.type) ? `(this.${camel(item.name)} == null ? "null" : "[REDACTED]")` : `this.${camel(item.name)}`] as const),
        ["server", "this.server"],
        ["baseUrl", "this.baseUrl"],
        ["timeoutMs", "this.timeoutMs"],
        ["retry", "this.retry"],
        ["maxRedirects", "this.maxRedirects"],
      ];
      fn.line(`return "Builder{" + ${shown.map(([name, value], index) => `"${index === 0 ? "" : ", "}${name}=" + ${value}`).join(" + ")} + "}";`);
    }).line("}");
    config.forEach((item) => {
      const doc = `${item.doc ?? item.name}${item.optional ? " Optional." : " Required."}`;
      if (item.credential !== true) return setter(camel(item.name), configType(item), doc, `this.${camel(item.name)} = value;`);
      setter(camel(item.name), "String", `${doc} The text of the secret.`, `this.${camel(item.name)} = Credential.of(value);`);
      setter(camel(item.name), "Credential", `${doc} A function that returns the secret; it is called before every request that needs it, e.g. to fetch a token from a vault.`, `this.${camel(item.name)} = value;`);
    });
    setter("server", "String", `A named server: ${ir.servers.map((server) => server.name).join(", ")}. Defaults to ${ir.defaultServer}.`, "this.server = value;");
    setter("baseUrl", "String", "A base URL that replaces the server, e.g. for a proxy or a local mock.", "this.baseUrl = value;");
    setter("transport", "Transport", "Sends the requests; defaults to java.net.http.", "this.transport = value;");
    setter("timeoutMs", "Long", "Timeout of each request in milliseconds; null for none. Defaults to 60000.", "this.timeoutMs = value;");
    setter("retry", "RetryPolicy", "The retry policy of every call; a call's CallOptions.retry() replaces it. Retries are off by default (maxRetries 0).", "this.retry = value;");
    setter("maxRedirects", "int", "The most redirects followed per attempt; 0 turns following off. Defaults to 5.", "this.maxRedirects = value;");
    setter("middleware", "MiddlewareEntry", "Adds your own middleware; it runs after the SDK's own middleware.", "this.middleware.add(value);");
    setter("onEvent", "EventListener", "Adds a listener for the request lifecycle events (request.start, request.retry, request.end, request.error) and events emitted by middleware; call it again for more listeners. A listener that throws never breaks a call.", "this.listeners.add(value);");
    setter("onEvents", "List<EventListener>", "Adds several event listeners at once; they all receive every event, in order.", "this.listeners.addAll(value);");
    setter("tracer", "Observe.Tracer", "Starts a span per call and sends its traceparent header, e.g. an adapter over OpenTelemetry. A tracer that throws never breaks a call.", "this.tracer = value;");
    setter("clock", "Clock", "The clock middleware uses to measure and wait; defaults to the system clock.", "this.clock = value;");
    setter("proxy", "ProxySelector", "Routes requests through a proxy (default transport only).", "this.proxy = value;");
    setter("sslContext", "SSLContext", "The TLS context, e.g. for a private CA (default transport only).", "this.sslContext = value;");
    setter("allowPaginationOrigin", "String", "Adds an origin (scheme://host[:port]) a Link pagination URL may leave the base URL for. Same-origin is always allowed.", "this.allowedPaginationOrigins.add(value);");
    if (versions !== undefined) setter("apiVersion", "String", `The API version to use, sent as ${versions.header}: ${versions.values.join(", ")}. Defaults to ${versions.values.at(-1) ?? ""}, the newest.`, "this.apiVersion = value;");
    body.line();
    javadoc(body, [`Creates the client; throws IllegalStateException when required configuration is missing.`]);
    body.line(`public ${client} build() {`).indent((fn) => {
      config
        .filter((item) => !item.optional)
        .forEach((item) => fn.line(`if (${camel(item.name)} == null) {`).indent((b) => b.line(`throw new IllegalStateException(${str(`${item.name} is required`)});`)).line("}"));
      fn.line("if (baseUrl == null && !SERVERS.containsKey(server)) {").indent((b) =>
        b.line(`throw new IllegalStateException("unknown server " + server + "; use one of " + SERVERS.keySet());`),
      ).line("}");
      fn.line(`return new ${client}(this);`);
    });
    body.line("}");
  });
  writer.line("}");
}

/** transport: the runtime class used when the builder gets none (JdkTransport, or UrlConnectionTransport for Java 8). */
export function emitClient(ir: Ir, header: string, pkg: string, native: ReadonlySet<string>, sdk: { readonly name: string; readonly version: string }, transport: string): string {
  checkOperationNames(ir);
  const client = clientName(ir);
  const registry = [...new Set(ir.operations.flatMap((operation) => operation.use))].sort();
  const writer = fileStart(header, pkg, [
    ...MODEL_IMPORTS,
    "java.io.InputStream",
    "java.net.ProxySelector",
    "java.util.HashMap",
    "javax.net.ssl.SSLContext",
    "java.util.Arrays",
    ...["CallOptions", "Clock", "EventListener", ...(configFields(ir).some((item) => item.credential === true) ? ["Credential"] : []), transport, "RetryPolicy", "MiddlewareEntry", "OperationSpec", "Pages", "Links", "Waits", "MultipartForm", "RawResult", "EventStream", "SdkInfo", "Transport", "ClientRuntime", "Decode", "Observe"].map((name) => `${pkg}.runtime.${name}`),
  ]);
  javadoc(writer, [ir.doc ?? ir.name, "", "Thread-safe: build one client and share it.", `Create one with ${client}.builder()...build().`]);
  writer.line(`public class ${client} implements AutoCloseable {`).indent((body) => {
    javadoc(body, ["Server names and their base URLs."]);
    body.line("public static final Map<String, String> SERVERS = servers$();");
    javadoc(body, ["The server used when none is chosen."]);
    body.line(`public static final String DEFAULT_SERVER = ${str(ir.defaultServer)};`);
    body.line("private static final long DEFAULT_TIMEOUT_MS = 60000L;").line("private static final int DEFAULT_MAX_REDIRECTS = 5;").line();
    ir.operations.forEach((operation) => emitSpec(body, ir, operation));
    body.line().line("private final ClientRuntime runtime;").line("private final Raw raw = new Raw();").line();

    body.line(`protected ${client}(Builder builder) {`).indent((fn) => {
      fn.line("Clock clock = builder.clock == null ? Clock.system() : builder.clock;");
      fn.line(`Transport transport = builder.transport == null ? new ${transport}(builder.proxy, builder.sslContext) : builder.transport;`);
      fn.line(`List<MiddlewareEntry> sdk = Arrays.asList(${ir.use.map((name) => entryFor(ir, name, native)).join(", ")});`);
      fn.line("Map<String, MiddlewareEntry> registry = new HashMap<>();");
      registry.forEach((name) => fn.line(`registry.put(${str(name)}, ${entryFor(ir, name, native)});`));
      fn.line("String baseUrl = builder.baseUrl == null ? SERVERS.get(builder.server) : builder.baseUrl;");
      const versions = ir.apiVersions;
      const version = versions === undefined ? ", null" : `, new ClientRuntime.ApiVersion(${str(versions.header)}, builder.apiVersion, Arrays.asList(${versions.values.map(str).join(", ")}))`;
      fn.line(`this.runtime = new ClientRuntime(baseUrl, transport, clock, sdk, registry, builder.middleware, builder.listeners, builder.timeoutMs, new SdkInfo(${str(sdk.name)}, ${str(sdk.version)}, "java")${version}, builder.allowedPaginationOrigins, builder.tracer, builder.retry, builder.maxRedirects, builder.transport == null);`);
    });
    body.line("}");
    body.line();
    javadoc(body, [`A new builder for ${client}.`]);
    body.line("public static Builder builder() {").indent((fn) => fn.line("return new Builder();")).line("}");
    body.line();
    javadoc(body, ["Releases the connections of the transport this client built. A transport passed to the builder is not closed: it is its owner's to close.", "On Java 21 and later the default transport closes its HttpClient; on older versions there is nothing to release, and the connections go with the client."]);
    body.line("@Override").line("public void close() {").indent((fn) => fn.line("runtime.close();")).line("}");
    body.line();
    javadoc(body, ["The same operations, returning RawResult so the HTTP status and headers are available."]);
    body.line("public Raw raw() {").indent((fn) => fn.line("return raw;")).line("}");
    ir.operations.forEach((operation) => {
      emitMethods(body, operation);
      if (operation.paginate !== undefined) emitIterator(body, ir, operation, operation.paginate);
      if (operation.wait !== undefined) emitWait(body, ir, operation, operation.wait);
    });

    body.line();
    body.line("private static Map<String, String> servers$() {").indent((fn) => {
      fn.line("Map<String, String> servers = new LinkedHashMap<>();");
      ir.servers.forEach((server) => fn.line(`servers.put(${str(server.name)}, ${str(server.url)});`));
      fn.line("return Collections.unmodifiableMap(servers);");
    });
    body.line("}");
    body.line().line("private static Map<String, Object> config$(Object... pairs) {").indent((fn) => {
      fn.line("Map<String, Object> config = new LinkedHashMap<>();");
      fn.line("for (int i = 0; i < pairs.length; i += 2) {").indent((loop) => loop.line("config.put((String) pairs[i], pairs[i + 1]);")).line("}");
      fn.line("return config;");
    });
    body.line("}");

    body.line();
    javadoc(body, ["Operations that return the decoded result together with the HTTP response."]);
    body.line("public final class Raw {").indent((rawBody) => {
      rawBody.line("private Raw() {").line("}");
      ir.operations.forEach((operation) => emitRawMethods(rawBody, ir, operation));
    });
    body.line("}");
    body.line();
    emitBuilder(body, ir, client);
  });
  return writer.line("}").toString();
}

/** <Operation>Params: the query and header parameters of one operation. */
export function emitParams(operation: Operation, header: string, pkg: string): string {
  const name = paramsClass(operation);
  const params = namedParams(operation);
  const writer = fileStart(header, pkg, MODEL_IMPORTS);
  javadoc(writer, [`Query and header parameters of ${operation.name}.`]);
  writer.line(`public final class ${name} {`).indent((body) => {
    params.forEach((param) => body.line(`private final ${javaType(param.type, `operations.${operation.name}.params.${param.name}`)} ${camel(param.name)};`));
    body.line().line(`private ${name}(Builder builder) {`).indent((fn) => {
      params
        .filter((param) => !param.optional)
        .forEach((param) => fn.line(`if (builder.${camel(param.name)} == null) {`).indent((b) => b.line(`throw new IllegalStateException(${str(`${param.name} is required`)});`)).line("}"));
      params.forEach((param) => fn.line(`this.${camel(param.name)} = builder.${camel(param.name)};`));
    });
    body.line("}");
    body.line();
    javadoc(body, [`A new builder for ${name}.`]);
    body.line("public static Builder builder() {").indent((fn) => fn.line("return new Builder();")).line("}");
    body.line();
    javadoc(body, ["A builder that starts from these parameters, e.g. to change one of them."]);
    body.line("public Builder toBuilder() {").indent((fn) => {
      fn.line("Builder builder = new Builder();");
      params.forEach((param) => fn.line(`builder.${camel(param.name)} = ${camel(param.name)};`));
      fn.line("return builder;");
    });
    body.line("}");
    params.forEach((param) => {
      body.line();
      javadoc(body, [`${param.doc ?? param.name} (${param.in} parameter "${paramWireName(param)}"); null when not set.`]);
      body.line(`public ${javaType(param.type, param.name)} ${camel(param.name)}() {`).indent((fn) => fn.line(`return ${camel(param.name)};`)).line("}");
    });
    body.line();
    javadoc(body, [`Builds ${name}.`]);
    body.line("public static final class Builder {").indent((builder) => {
      params.forEach((param) => builder.line(`private ${javaType(param.type, param.name)} ${camel(param.name)};`));
      builder.line().line("private Builder() {").line("}");
      params.forEach((param) => {
        builder.line();
        javadoc(builder, [`Sets ${param.name}${param.optional ? "" : " (required)"}.`]);
        builder.line(`public Builder ${camel(param.name)}(${javaType(param.type, param.name)} value) {`).indent((fn) => fn.line(`this.${camel(param.name)} = value;`).line("return this;")).line("}");
      });
      builder.line();
      javadoc(builder, [`Creates the ${name}.`]);
      builder.line(`public ${name} build() {`).indent((fn) => fn.line(`return new ${name}(this);`)).line("}");
    });
    body.line("}");
  });
  return writer.line("}").toString();
}
