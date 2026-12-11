// <module>/client.py: the client class, its raw variant and one OperationSpec per operation.

import type { CodeWriter } from "@sdkloom/codegen";
import { bodyCursorPath, pagedItems, paramWireName, retainedPollParams, textResult, type Field, type Ir, type Operation, type Pagination, type TypeNode, type Wait } from "@sdkloom/ir";
import { errorClass, python } from "./emit-models.ts";
import { pythonName } from "@sdkloom/transpile";
import { decoder, docstring, encoder, pyType, resultDecoder, snake, str } from "./names.ts";
import { assign, classLine, def, PY3, preamble, typingImport, type Param, type PythonStyle } from "./style.ts";

export function clientName(ir: Ir): string {
  return `${ir.name}Client`;
}

export function asyncClientName(ir: Ir): string {
  return `Async${clientName(ir)}`;
}

/** `async def` for the def line of an async method. */
function asyncDef(style: PythonStyle, name: string, params: readonly Param[], returns: string): string {
  return `async ${def(style, name, params, returns)}`;
}

const CLIENT_OPTIONS = ["server", "base_url", "transport", "timeout_ms", "retry", "max_redirects", "allowed_pagination_origins", "middleware", "on_event", "tracer", "clock", "proxy", "ssl_context"];

export function configFields(ir: Ir): Field[] {
  const fields = new Map<string, Field>();
  for (const middleware of ir.middlewares) {
    for (const item of middleware.config) {
      if (CLIENT_OPTIONS.includes(snake(item.name))) throw new Error(`config field ${item.name} of middleware ${middleware.name} collides with a client option`);
      if (!fields.has(item.name)) fields.set(item.name, item);
    }
  }
  return [...fields.values()];
}

/** The type of a config field: a credential may also be a function that returns the text (the async client's may be async). */
export function configType(item: Field, asynchronous = false): string {
  if (item.credential !== true) return pyType(item.type);
  return asynchronous ? "Union[str, Callable[[], Union[str, Awaitable[str]]]]" : "Union[str, Callable[[], str]]";
}

function hasCredential(ir: Ir): boolean {
  return configFields(ir).some((item) => item.credential === true);
}

function kind(node: TypeNode | undefined): "json" | "bytes" | "stream" | "multipart" | undefined {
  if (node === undefined) return undefined;
  return node.kind === "primitive" && (node.name === "bytes" || node.name === "stream" || node.name === "multipart") ? node.name : "json";
}

export function resultType(node: TypeNode | undefined, nullable = false): string {
  const k = kind(node);
  if (k === undefined) return "None";
  if (k === "bytes") return "bytes";
  if (k === "stream") return "Iterator[bytes]";
  return nullable ? `Optional[${pyType(node as TypeNode)}]` : pyType(node as TypeNode);
}

/** The type a call returns: Optional[T] when a 204 or an empty body may give no result; str for a text result. */
export function returnsType(operation: Operation): string {
  const type = textResult(operation) ? "str" : resultType(operation.returns, operation.returnsNullable === true);
  return operation.returnsOptional === true && type !== "None" ? `Optional[${type}]` : type;
}

/** What the async client's call gives for a stream result: an async iterator over the chunks as they arrive. */
function asyncStreamType(operation: Operation): string {
  return operation.returnsOptional === true ? "Optional[AsyncIterator[bytes]]" : "AsyncIterator[bytes]";
}

function bodyType(node: TypeNode): string {
  return kind(node) === "stream" ? "Union[bytes, Iterable[bytes]]" : pyType(node);
}

/** The body as the runtime sends it: unions get their tag, bytes and streams pass through. */
function bodyValue(ir: Ir, operation: Operation): string {
  if (operation.body === undefined || kind(operation.body) !== "json") return "body";
  const encoded = encoder(ir, operation.body, "body");
  return encoded === "body" ? "body" : `None if body is None else ${encoded}`;
}

/** Path parameters and the body are positional; everything else is keyword-only (by convention on Python 2.7). */
export function parameters(ir: Ir, operation: Operation): { params: Param[]; args: string; call: string } {
  const path = operation.params.filter((param) => param.in === "path");
  const named = operation.params.filter((param) => param.in !== "path");
  const positional: Param[] = [...path.map((param): Param => [snake(param.name), pyType(param.type)]), ...(operation.body === undefined ? [] : [["body", bodyType(operation.body)] as Param])];
  const keywords: Param[] = [
    ...named.map((param): Param => (param.optional ? [snake(param.name), pyType(param.type), "UNSET"] : [snake(param.name), pyType(param.type)])),
    ["options", "Optional[CallOptions]", "None"],
  ];
  const all = [...operation.params.map((param) => `${str(paramWireName(param))}: ${snake(param.name)}`), ...(operation.body === undefined ? [] : [`"body": ${bodyValue(ir, operation)}`])];
  const call = [...path.map((param) => snake(param.name)), ...(operation.body === undefined ? [] : ["body"]), ...named.map((param) => `${snake(param.name)}=${snake(param.name)}`), "options=options"];
  return { params: [["self"], ...positional, "*", ...keywords], args: `{${all.join(", ")}}`, call: call.join(", ") };
}

function specName(operation: Operation): string {
  return `_${snake(operation.name).toUpperCase()}`;
}

/** An event stream whose data stays text: no decoder, the data is a str. */
export function textEvents(node: TypeNode): boolean {
  return node.kind === "primitive" && node.name === "string";
}

function resultKind(operation: Operation): string | undefined {
  if (operation.events !== undefined) return "events";
  return textResult(operation) ? "text" : kind(operation.returns);
}

function emitSpec(writer: CodeWriter, ir: Ir, operation: Operation): void {
  const result = resultKind(operation);
  writer.line(`${specName(operation)} = OperationSpec(`).indent((body) => {
    body.line(`name=${str(operation.name)},`);
    body.line(`method=${str(operation.method)},`);
    body.line(`path=${str(operation.path)},`);
    body.line(`params=(${operation.params.map((param) => `ParamSpec(${str(paramWireName(param))}, ${str(param.in)}), `).join("")}),`);
    if (operation.body !== undefined) body.line(`body=${str(operation.form === true ? "form" : (kind(operation.body) ?? "json"))},`);
    if (operation.contentType !== undefined) body.line(`content_type=${str(operation.contentType)},`);
    if (operation.multipart !== undefined) {
      body.line(`parts=(${operation.multipart.map((part) => `PartSpec(${str(part.name)}, ${part.file ? "True" : "False"}${part.optional ? ", True" : ", False"}${part.contentType === undefined ? "" : `, ${str(part.contentType)}`}), `).join("")}),`);
    }
    if (result !== undefined) body.line(`result=${str(result)},`);
    if (operation.accept !== undefined) body.line(`accept=${str(operation.accept)},`);
    if (operation.returnsOptional === true) body.line("optional=True,");
    if (operation.responseHeaders !== undefined) {
      const kindOf = (header: { readonly type: TypeNode }): string => (header.type.kind === "enum" ? "enum" : header.type.kind === "primitive" && header.type.name !== "secret" ? header.type.name : "string");
      body.line(`headers=(${operation.responseHeaders.map((header) => `HeaderSpec(${str(snake(header.name))}, ${str(header.wire ?? header.name)}, ${str(kindOf(header))}, ${header.optional ? "True" : "False"}${header.type.kind === "enum" ? `, (${header.type.values.map((value) => `${str(value)}, `).join("")})` : ""}), `).join("")}),`);
    }
    if (result === "json" && operation.returns !== undefined) body.line(`decode=${resultDecoder(ir, operation, operation.returns)},`);
    if (operation.events !== undefined && !textEvents(operation.events)) body.line(`decode_event=${decoder(ir, operation.events, `operations.${operation.name}.events`)},`);
    body.line("errors={").indent((errors) =>
      operation.errors.forEach((error) => errors.line(`${error.status}: lambda status, body, response: ${errorClass(error.name)}(status, body, response, ${str(error.name)}),`)),
    );
    body.line("},");
    body.line(`use=(${operation.use.map((name) => `${str(name)}, `).join("")}),`);
    if (operation.skip !== undefined && operation.skip.length > 0) body.line(`skip=(${operation.skip.map((name) => `${str(name)}, `).join("")}),`);
    if (operation.since !== undefined) body.line(`since=${str(operation.since)},`);
  });
  writer.line(")").line();
}

function operationDoc(operation: Operation): string[] {
  return [
    operation.doc ?? operation.name,
    "",
    `HTTP: ${operation.method} ${operation.path}`,
    ...(operation.events === undefined ? [] : [`Server-sent events, read as they arrive; each data is ${pyType(operation.events)}. The request is sent when iteration starts.`]),
    ...(operation.since === undefined ? [] : [`Since API version ${operation.since}.`]),
    ...(operation.stability === "stable" ? [] : [`Stability: ${operation.stability}`]),
    ...operation.errors.map((error) => `Raises ${errorClass(error.name)} for HTTP ${error.status}.`),
    "Raises ApiError for any other non-2xx response.",
    ...(operation.deprecated === undefined ? [] : [`Deprecated: ${operation.deprecated}`]),
  ];
}

function configValue(ir: Ir, name: string): string {
  const middleware = ir.middlewares.find((candidate) => candidate.name === name);
  if (middleware === undefined) throw new Error(`unknown middleware ${name}`);
  const credentials = middleware.config.filter((item) => item.credential === true);
  const names = credentials.length === 0 ? "" : `, (${credentials.map((item) => `${str(snake(item.name))}, `).join("")})`;
  return `entry(${str(name)}, _middleware.${pythonName(name)}, {${middleware.config.map((item) => `${str(snake(item.name))}: ${snake(item.name)}`).join(", ")}}${names})`;
}

/** The constructor's parameters, shared by the blocking and the async client. */
function clientSettings(ir: Ir, asynchronous: boolean): Param[] {
  return [
    ["self"],
    "*",
    // A parameter that defaults to None is Optional[...]: PEP 484 forbids an implicit Optional, and mypy and pyright reject it.
    ...configFields(ir).map((item): Param => (item.optional ? [snake(item.name), `Optional[${configType(item, asynchronous)}]`, "None"] : [snake(item.name), configType(item, asynchronous)])),
    ["server", "str", "DEFAULT_SERVER"],
    ["base_url", "Optional[str]", "None"],
    ["transport", "Optional[Transport]", "None"],
    ["timeout_ms", "int", "DEFAULT_TIMEOUT_MS"],
    ["retry", "Optional[RetryPolicy]", "None"],
    ["max_redirects", "int", "DEFAULT_MAX_REDIRECTS"],
    ["allowed_pagination_origins", "Sequence[str]", "()"],
    ["middleware", "Sequence[MiddlewareEntry]", "()"],
    ["on_event", "Union[EventListener, Sequence[EventListener], None]", "None"],
    ["tracer", "Optional[Tracer]", "None"],
    ["clock", "Any", "None"],
    ["proxy", "Optional[str]", "None"],
    ["ssl_context", "Optional[_ssl.SSLContext]", "None"],
    ...(ir.apiVersions === undefined ? [] : [["api_version", "Optional[str]", "None"] as Param]),
  ];
}

const ASYNC_NOTE = [
  "Runs the blocking client on worker threads (asyncio's default executor): the standard library has no asynchronous",
  "HTTP, so each call, and each step of an event stream, holds one thread while it waits for the network. Middleware,",
  "transport and errors are those of the blocking client. Cancelling an awaiting task stops the wait at once; a request",
  "already sent may finish in the background, but no retry, redirect or wait goes on. Safe to share between tasks and",
  "threads. Close it with `await client.aclose()` or `async with`.",
];

function emitAsyncClass(writer: CodeWriter, ir: Ir, style: PythonStyle): void {
  writer.line(classLine(style, "_AsyncRaw")).indent((body) => {
    docstring(body, ["The same operations, returning RawResult(data, response) so the HTTP status and headers are available."]);
    body.line(def(style, "__init__", [["self"], ["runtime", "ClientRuntime"]], "None")).indent((fn) => fn.line("self._runtime = runtime"));
    ir.operations.forEach((operation) => {
      const { params, args } = parameters(ir, operation);
      body.line().line(asyncDef(style, snake(operation.name), params, "RawResult")).indent((fn) => fn.line(`return await call_async(self._runtime, ${specName(operation)}, ${args}, options)`));
    });
  });
  writer.line().line();

  const settings = clientSettings(ir, true);
  const forwarded = settings.flatMap((param) => (param === "*" || param[0] === "self" ? [] : [`${param[0]}=${param[0]}`]));
  writer.line(classLine(style, asyncClientName(ir))).indent((body) => {
    docstring(body, [ir.doc ?? ir.name, "", `The async client: the operations of ${clientName(ir)} as coroutines, async generators and async iterators.`, "", ...ASYNC_NOTE]);
    body.line(def(style, "__init__", settings, "None")).indent((fn) => {
      fn.line(`client = ${clientName(ir)}(${forwarded.join(", ")})${hasCredential(ir) ? "  # type: ignore[arg-type]" : ""}`);
      fn.line("self._client = client");
      fn.line("self.raw = _AsyncRaw(client.raw._runtime)");
      fn.line("self._clock = client._clock");
    });
    body.line().line(asyncDef(style, "aclose", [["self"]], "None")).indent((fn) => {
      docstring(fn, ["Releases the connections the default transport keeps; a transport you passed in is yours to close."]);
      fn.line("self._client.close()");
    });
    body.line().line(asyncDef(style, "__aenter__", [["self"]], asyncClientName(ir))).indent((fn) => fn.line("return self"));
    body.line().line(asyncDef(style, "__aexit__", [["self"], ["*exc_info", "Any"]], "None")).indent((fn) => fn.line("await self.aclose()"));
    ir.operations.forEach((operation) => {
      const { params, call } = parameters(ir, operation);
      const name = snake(operation.name);
      // A stream result is an async iterator over the chunks as they arrive: each one is read on a worker thread.
      const streamed = operation.events === undefined && !textResult(operation) && kind(operation.returns) === "stream";
      const returns = operation.events !== undefined ? "AsyncIterator[ServerSentEvent]" : streamed ? asyncStreamType(operation) : returnsType(operation);
      body.line().line(asyncDef(style, name, params, returns)).indent((fn) => {
        docstring(fn, operationDoc(operation));
        if (operation.deprecated !== undefined) fn.line(`warnings.warn(${str(`${name} is deprecated: ${operation.deprecated}`)}, DeprecationWarning, stacklevel=2)`);
        if (streamed) {
          fn.line(`data = (await self.raw.${name}(${call})).data`);
          fn.line(operation.returnsOptional === true ? "return None if data is None else iterate_blocking(data)" : "return iterate_blocking(data)");
          return;
        }
        if (operation.events === undefined) {
          fn.line(`return (await self.raw.${name}(${call})).data`);
          return;
        }
        fn.line(`raw = await self.raw.${name}(${call})`);
        fn.line("stream = iterate_blocking(raw.data)");
        fn.line("try:").indent((loop) => loop.line("async for event in stream:").indent((each) => each.line("yield event")));
        fn.line("finally:").indent((done) => done.line("await stream.aclose()"));
      });
      if (operation.paginate !== undefined) emitIterator(body, ir, operation, operation.paginate, style, true);
      if (operation.wait !== undefined) emitWait(body, ir, operation, operation.wait, style, true);
    });
  });
}

function emitClass(writer: CodeWriter, ir: Ir, sdk: { readonly name: string; readonly version: string }, style: PythonStyle, asynchronous: boolean): void {
  const opLevel = [...new Set(ir.operations.flatMap((operation) => operation.use))].sort();
  writer.line(classLine(style, "_Raw")).indent((body) => {
    docstring(body, ["The same operations, returning RawResult(data, response) so the HTTP status and headers are available."]);
    body.line(def(style, "__init__", [["self"], ["runtime", "ClientRuntime"]], "None")).indent((fn) => fn.line("self._runtime = runtime"));
    ir.operations.forEach((operation) => {
      const { params, args } = parameters(ir, operation);
      body.line().line(def(style, snake(operation.name), params, "RawResult")).indent((fn) => fn.line(`return call_operation(self._runtime, ${specName(operation)}, ${args}, options)`));
    });
  });
  writer.line().line();

  const settings = clientSettings(ir, false);
  writer.line(classLine(style, clientName(ir))).indent((body) => {
    docstring(body, [ir.doc ?? ir.name, "", "Thread-safe: one client can be shared between threads."]);
    body.line(def(style, "__init__", settings, "None")).indent((fn) => {
      fn.line("clock = clock or SystemClock()");
      fn.line("runtime = ClientRuntime(").indent((args) => {
        args.line("base_url=base_url or SERVERS[server],");
        args.line("transport=transport or UrllibTransport(proxy=proxy, ssl_context=ssl_context),");
        args.line("clock=clock,");
        args.line("state=State(clock),");
        args.line(`middleware=(${ir.use.map((name) => `${configValue(ir, name)}, `).join("")}),`);
        args.line(`registry={${opLevel.map((name) => `${str(name)}: ${configValue(ir, name)}`).join(", ")}},`);
        args.line("user_middleware=tuple(middleware),");
        args.line("listeners=(on_event,) if callable(on_event) else tuple(on_event or ()),");
        args.line("tracer=tracer,");
        args.line("timeout_ms=timeout_ms,");
        args.line("retry=retry,");
        args.line("max_redirects=max_redirects,");
        args.line("allowed_pagination_origins=tuple(allowed_pagination_origins),");
        args.line(`sdk=SdkInfo(${str(sdk.name)}, ${str(sdk.version)}, "python"),`);
        const versions = ir.apiVersions;
        if (versions !== undefined) args.line(`api_version=ApiVersion(${str(versions.header)}, api_version or ${str(versions.values.at(-1) ?? "")}, (${versions.values.map((value) => `${str(value)}, `).join("")})),`);
      });
      fn.line(")");
      fn.line("self.raw = _Raw(runtime)");
      fn.line("self._clock = clock");
      fn.line("self._owns_transport = transport is None");
    });
    body.line().line(def(style, "close", [["self"]], "None")).indent((fn) => {
      docstring(fn, ["Releases the connections the default transport keeps open; a transport you passed in is yours to close."]);
      fn.line("close = getattr(self.raw._runtime.transport, \"close\", None)");
      fn.line("if self._owns_transport and close is not None:").indent((branch) => branch.line("close()"));
    });
    body.line().line(def(style, "__enter__", [["self"]], clientName(ir))).indent((fn) => fn.line("return self"));
    body.line().line(def(style, "__exit__", [["self"], ["*exc_info", "Any"]], "None")).indent((fn) => fn.line("self.close()"));
    ir.operations.forEach((operation) => {
      const { params, call } = parameters(ir, operation);
      const returns = operation.events === undefined ? returnsType(operation) : "Iterator[ServerSentEvent]";
      body.line().line(def(style, snake(operation.name), params, returns)).indent((fn) => {
        docstring(fn, operationDoc(operation));
        if (operation.deprecated !== undefined) fn.line(`warnings.warn(${str(`${snake(operation.name)} is deprecated: ${operation.deprecated}`)}, DeprecationWarning, stacklevel=2)`);
        if (operation.events === undefined) fn.line(`return self.raw.${snake(operation.name)}(${call}).data`);
        else fn.line(`for event in self.raw.${snake(operation.name)}(${call}).data:`).indent((loop) => loop.line("yield event"));
      });
      if (operation.paginate !== undefined) emitIterator(body, ir, operation, operation.paginate, style);
      if (operation.wait !== undefined) emitWait(body, ir, operation, operation.wait, style);
    });
  });
  if (asynchronous) {
    writer.line().line();
    emitAsyncClass(writer, ir, style);
  }
}

/** <name>_all: every item of every page, fetched as the caller iterates (kit block pagination.iterate). */
/** <name>_and_wait: starts the work, then polls until it is done (kit block lro.wait). */
function emitWait(writer: CodeWriter, ir: Ir, operation: Operation, wait: Wait, style: PythonStyle, asynchronous = false): void {
  const { params, call } = parameters(ir, operation);
  const name = snake(operation.name);
  const poll = ir.operations.find((candidate) => candidate.name === wait.poll);
  if (poll === undefined) throw new Error(`operations.${operation.name}.wait: no operation ${wait.poll}`);
  const retained = retainedPollParams(operation, poll, wait);
  const taken = retained.find((param) => ["self", "first", "done", "current"].includes(snake(param.name)));
  if (taken !== undefined) throw new Error(`operations.${operation.name}.wait: parameter ${taken.name} would shadow a variable of ${name}_and_wait; rename it`);
  // The poll operation's path parameters come first, in its own order; the others are keywords. The id is read from the result.
  const pollPath = poll.params.filter((param) => param.in === "path").map((param) => (param.name === wait.param ? `current.${snake(wait.from)}` : snake(param.name)));
  const pollNamed = poll.params.filter((param) => param.in !== "path" && retained.includes(param)).map((param) => `${snake(param.name)}=${snake(param.name)}`);
  const pollCall = [...pollPath, ...pollNamed, "options=options"].join(", ");
  const [define, wait_, await_] = asynchronous ? [asyncDef, "wait_until_async", "await "] : [def, "wait_until", ""];
  writer.line().line(define(style, `${name}_and_wait`, params, returnsType(operation))).indent((fn) => {
    docstring(fn, [
      `${name}, then ${snake(wait.poll)} every ${wait.intervalMs} ms until ${snake(wait.field)} is ${wait.done.join(" or ")}; the finished result.`,
      "",
      `Raises WaitTimeoutError when the work is not done within ${wait.timeoutMs} ms.`,
    ]);
    fn.line(`first = ${await_}self.${name}(${call})`);
    fn.line(`done = (${wait.done.map((value) => `${str(value)}, `).join("")})`);
    fn.line(`return ${await_}${wait_}(first, lambda current: self.${snake(wait.poll)}(${pollCall}), lambda current: current.${snake(wait.field)} in done, self._clock, ${wait.intervalMs}, ${wait.timeoutMs})`);
  });
}

/** The next call's keyword arguments: `params` with the cursor set, as a query parameter or in a (nested) body field, replacing each model on the way. */
function withCursor(paginate: Extract<Pagination, { kind: "cursor" }>, param: string): string {
  const path = bodyCursorPath(paginate);
  if (path === undefined) return `dict(params, **{${param}: cursor})`;
  const nest = (prefix: string, rest: readonly string[]): string => {
    const [name, ...tail] = rest as [string, ...string[]];
    return `replace(${prefix}, ${snake(name)}=${tail.length === 0 ? "cursor" : nest(`${prefix}.${snake(name)}`, tail)})`;
  };
  return `dict(params, body=${nest('params["body"]', path)})`;
}

function emitIterator(writer: CodeWriter, ir: Ir, operation: Operation, paginate: Pagination, style: PythonStyle, asynchronous = false): void {
  const { item, field } = pagedItems(ir, operation);
  const { params } = parameters(ir, operation);
  const names = [...operation.params.map((param) => snake(param.name)), ...(operation.body === undefined ? [] : ["body"]), "options"];
  const name = snake(operation.name);
  const absent = (value: string): string => `${value} is UNSET or ${value} is None`;
  // The async iterator is an async generator made by paginate_async from the same pagination rules; fetch returns coroutines.
  const walk = asynchronous ? "paginate_async" : "paginate";
  writer.line().line(def(style, `${name}_all`, params, `${asynchronous ? "AsyncIterator" : "Iterator"}[${pyType(item)}]`)).indent((fn) => {
    docstring(fn, [asynchronous ? `Every item of every ${name} page, fetched as you iterate: \`async for item in client.${name}_all(...)\`.` : `Every item of every ${name} page, fetched as you iterate: \`for item in client.${name}_all(...)\`.`]);
    fn.line(assign(style, "first", "Dict[str, Any]", `{${names.map((entry) => `${str(entry)}: ${entry}`).join(", ")}}`));
    if (paginate.kind === "link") {
      // The Link header names the next page: the same operation is called with that URL.
      fn.line().line("def fetch(state):").indent((inner) => {
        inner.line('settings = first["options"] or CallOptions()');
        inner.line(`return self.raw.${name}(**dict(first, options=settings if state.get("url") is None else replace(settings, url=state["url"])))`);
      });
      fn.line().line("def next_params(state, page, items):").indent((inner) => {
        inner.line("target = next_link(page.response.header(\"link\"))");
        inner.line("if target is None:").indent((branch) => branch.line("return None"));
        inner.line('base = options.base_url if options is not None and options.base_url else self.raw._runtime.base_url');
        inner.line("return {\"url\": resolve_page_url(base, target, self.raw._runtime.allowed_pagination_origins)}");
      });
      fn.line().line(`return ${walk}({}, fetch, lambda page: ${field === undefined ? "page.data" : `page.data.${snake(field)}`}, next_params)`);
      return;
    }
    fn.line().line("def next_params(params, page, items):").indent((inner) => {
      const param = str(snake(paginate.param));
      if (paginate.kind === "after") {
        inner.line(`if not page.${snake(paginate.more)} or not items:`).indent((branch) => branch.line("return None"));
        inner.line(`return dict(params, **{${param}: items[-1].${snake(paginate.id)}})`);
      } else if (paginate.kind === "cursor") {
        inner.line(`cursor = page.${snake(paginate.next)}`);
        inner.line(`if ${absent("cursor")} or cursor == "":`).indent((branch) => branch.line("return None"));
        inner.line(`return ${withCursor(paginate, param)}`);
      } else {
        const limit = paginate.limit === undefined ? undefined : `params[${str(snake(paginate.limit))}]`;
        const short = limit === undefined ? "" : ` or (not (${absent(limit)}) and len(items) < ${limit})`;
        inner.line(`if not items${short}:`).indent((branch) => branch.line("return None"));
        inner.line(`offset = 0 if ${absent(`params[${param}]`)} else params[${param}]`);
        inner.line(`return dict(params, **{${param}: offset + len(items)})`);
      }
    });
    fn.line();
    fn.line(`return ${walk}(first, lambda params: self.${name}(**params), lambda page: page.${snake(field ?? "")}, next_params)`);
  });
}

/** Client and mock attributes besides the operations; an operation with one of these names would shadow them. */
const TAKEN = ["raw", "transport", "clock", "events", "close", "aclose"];

export function emitClient(ir: Ir, header: string, sdk: { readonly name: string; readonly version: string }, style: PythonStyle = PY3, asynchronous = false): string {
  ir.operations.forEach((operation) => {
    if (TAKEN.includes(snake(operation.name))) throw new Error(`operation ${operation.name} would shadow the ${snake(operation.name)} attribute of the client or its mock; rename the operation`);
  });
  const body = python();
  body.line("SERVERS = {").indent((servers) => ir.servers.forEach((server) => servers.line(`${str(server.name)}: ${str(server.url)},`)));
  body.line("}").line(`DEFAULT_SERVER = ${str(ir.defaultServer)}`).line("DEFAULT_TIMEOUT_MS = 60000").line();
  ir.operations.forEach((operation) => emitSpec(body, ir, operation));
  body.line();
  emitClass(body, ir, sdk, style, asynchronous);
  const text = body.toString();

  const errors = [...new Set(ir.operations.flatMap((operation) => operation.errors.map((error) => errorClass(error.name))))].sort();
  const writer = preamble(python().line(header), style);
  writer.line("import ssl as _ssl").line("import warnings  # noqa: F401");
  writer.line("from decimal import Decimal  # noqa: F401");
  typingImport(writer, style, `Any, ${asynchronous ? "AsyncIterator, " : ""}${hasCredential(ir) ? `${asynchronous ? "Awaitable, " : ""}Callable, ` : ""}Dict, Iterable, Iterator, List, Optional, Sequence, Union`).line();
  writer.line("from . import middleware as _middleware  # noqa: F401");
  writer.line("from ._runtime.client import ApiVersion, CallOptions, ClientRuntime, MiddlewareEntry, OperationSpec, ParamSpec, RawResult, call_operation, entry  # noqa: F401");
  writer.line("from ._runtime.context import EventListener, SdkInfo, State, SystemClock");
  writer.line("from ._runtime.observe import Tracer");
  writer.line("from ._runtime.resilience import DEFAULT_MAX_REDIRECTS, RetryPolicy");
  writer.line("from ._runtime.models import UNSET, as_boolean, as_bytes, as_date, as_datetime, as_decimal, as_enum, as_integer, as_list, as_map, as_number, as_string, as_unknown, as_uuid  # noqa: F401");
  writer.line("from ._runtime.compat import replace  # noqa: F401");
  writer.line("from ._runtime.pagination import next_link, paginate, resolve_page_url  # noqa: F401");
  writer.line("from ._runtime.sse import ServerSentEvent  # noqa: F401");
  writer.line("from ._runtime.wait import WaitTimeoutError, wait_until  # noqa: F401");
  if (asynchronous) writer.line("from ._runtime.aio import call_async, iterate_blocking, paginate_async, wait_until_async  # noqa: F401");
  writer.line("from ._runtime.headers import HeaderSpec  # noqa: F401");
  writer.line("from ._runtime.multipart import MultipartForm, PartSpec  # noqa: F401");
  writer.line("from ._runtime.transport import Transport, UrllibTransport");
  if (errors.length > 0) writer.line(`from .errors import ${errors.join(", ")}`);
  writer.line("from .models import *  # noqa: F401,F403").line().line();
  text.split("\n").forEach((line) => writer.line(line));
  return writer.toString();
}
