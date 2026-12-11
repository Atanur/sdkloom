// client.go: Options, NewClient, one method per operation, their raw variants and operation specs.

import type { CodeWriter } from "@sdkloom/codegen";
import { bodyCursorPath, pagedItems, paramWireName, retainedPollParams, textResult, type Field, type Ir, type Operation, type Pagination, type TypeNode, type Wait } from "@sdkloom/ir";
import { emitRedactedString, errorType, formatArgument } from "./emit-models.ts";
import { decoder, doc, encode, encoderFunc, exported, fieldType, go, goType, local, resultDecoder, RUNTIME, runtimeImport, str } from "./names.ts";
import { goName } from "@sdkloom/transpile";

/** Options every client has besides middleware configuration. */
export const CLIENT_OPTIONS = ["Server", "BaseURL", "Transport", "TimeoutMs", "Middleware", "OnEvent", "OnEvents", "Tracer", "Clock", "Proxy", "TLSConfig", "Retry", "MaxRedirects"];

export function configFields(ir: Ir): Field[] {
  const fields = new Map<string, Field>();
  for (const middleware of ir.middlewares) {
    for (const item of middleware.config) {
      if (CLIENT_OPTIONS.includes(exported(item.name))) throw new Error(`config field ${item.name} of middleware ${middleware.name} collides with a client option`);
      if (!fields.has(item.name)) fields.set(item.name, item);
    }
  }
  return [...fields.values()];
}

type Kind = "json" | "bytes" | "stream" | "multipart" | undefined;

export function kindOf(node: TypeNode | undefined): Kind {
  if (node === undefined) return undefined;
  return node.kind === "primitive" && (node.name === "bytes" || node.name === "stream" || node.name === "multipart") ? node.name : "json";
}

/** What a successful response is read as: the kind of the returned type, or text for a result with a non-JSON media type. */
export function resultKind(operation: Operation): "json" | "bytes" | "stream" | "text" | undefined {
  if (operation.returns === undefined) return undefined;
  return textResult(operation) ? "text" : (kindOf(operation.returns) as "json" | "bytes" | "stream");
}

/** An event stream whose data stays text: no decoder, the data is a string. */
export function textEvents(node: TypeNode): boolean {
  return node.kind === "primitive" && node.name === "string";
}

/** The Go type an operation returns: struct{} for nothing, []byte, io.Reader, or the decoded type. */
export function resultType(operation: Operation, prefix = ""): string {
  if (operation.events !== undefined) return `*${RUNTIME}.EventStream[${goType(operation.events, prefix)}]`;
  const kind = resultKind(operation);
  if (kind === undefined) return "struct{}";
  const type = kind === "bytes" ? "[]byte" : kind === "stream" ? "io.Reader" : kind === "text" ? "string" : fieldType({ type: operation.returns as TypeNode, optional: false, nullable: operation.returnsNullable === true }, prefix);
  return operation.returnsOptional === true ? `${RUNTIME}.Opt[${type}]` : type;
}

export function paramsType(operation: Operation): string {
  return `${exported(operation.name)}Params`;
}

function named(operation: Operation): Operation["params"] {
  return operation.params.filter((param) => param.in !== "path");
}

function specName(operation: Operation): string {
  return `spec${exported(operation.name)}`;
}

/** The parameters after ctx: path parameters, the body, then a params struct when there are other parameters. */
export function signature(operation: Operation, prefix = ""): { declaration: string; call: string } {
  const path = operation.params.filter((param) => param.in === "path");
  const parts = [
    ...path.map((param) => `${local(param.name)} ${goType(param.type, prefix)}`),
    ...(operation.body === undefined ? [] : [`body ${kindOf(operation.body) === "json" || kindOf(operation.body) === "multipart" ? goType(operation.body, prefix) : kindOf(operation.body) === "bytes" ? "[]byte" : "io.Reader"}`]),
    ...(named(operation).length === 0 ? [] : [`params ${prefix}${paramsType(operation)}`]),
  ];
  const call = [...path.map((param) => local(param.name)), ...(operation.body === undefined ? [] : ["body"]), ...(named(operation).length === 0 ? [] : ["params"])];
  return { declaration: ["ctx context.Context", ...parts, `opts ...${RUNTIME}.CallOption`].join(", "), call: ["ctx", ...call, "opts..."].join(", ") };
}

function paramValue(ir: Ir, param: Operation["params"][number]): string {
  const field = `params.${exported(param.name)}`;
  return param.optional ? `${RUNTIME}.OptEncode(${field}, ${encoderFunc(ir, param.type)})` : encode(ir, param.type, field);
}

function emitParams(writer: CodeWriter, operation: Operation): void {
  if (named(operation).length === 0) return;
  doc(writer, [`${paramsType(operation)} are the query and header parameters of ${exported(operation.name)}.`]);
  writer.line(`type ${paramsType(operation)} struct {`).indent((body) => {
    named(operation).forEach((param) => {
      doc(body, param.doc === undefined ? [] : [param.doc]);
      body.line(`${exported(param.name)} ${fieldType({ type: param.type, optional: param.optional, nullable: false })}`);
    });
  });
  writer.line("}").line();
}

function emitSpec(writer: CodeWriter, ir: Ir, operation: Operation): void {
  const body = kindOf(operation.body);
  const result = operation.events === undefined ? resultKind(operation) : "events";
  writer.line(`var ${specName(operation)} = ${RUNTIME}.OperationSpec{`).indent((spec) => {
    spec.line(`Name: ${str(operation.name)},`);
    spec.line(`Method: ${str(operation.method)},`);
    spec.line(`Path: ${str(operation.path)},`);
    if (body !== undefined) spec.line(`Body: ${str(operation.form === true ? "form" : body)},`);
    if (result !== undefined) spec.line(`Result: ${str(result)},`);
    if (operation.contentType !== undefined) spec.line(`ContentType: ${str(operation.contentType)},`);
    if (operation.accept !== undefined) spec.line(`Accept: ${str(operation.accept)},`);
    if (operation.multipart !== undefined) {
      spec.line(`Parts: []${RUNTIME}.PartSpec{${operation.multipart.map((part) => `{Name: ${str(part.name)}${part.file ? ", File: true" : ""}${part.optional ? ", Optional: true" : ""}${part.contentType === undefined ? "" : `, ContentType: ${str(part.contentType)}`}}`).join(", ")}},`);
    }
    spec.line(`Errors: map[int]${RUNTIME}.ErrorFactory{`).indent((errors) =>
      operation.errors.forEach((error) =>
        errors.line(`${error.status}: func(status int, body any, response ${RUNTIME}.Response) error { return &${errorType(error.name)}{${RUNTIME}.NewAPIError(${str(error.name)}, status, body, response)} },`),
      ),
    );
    spec.line("},");
    spec.line(`Use: []string{${operation.use.map(str).join(", ")}},`);
    if (operation.skip !== undefined && operation.skip.length > 0) spec.line(`Skip: []string{${operation.skip.map(str).join(", ")}},`);
    if (operation.since !== undefined) spec.line(`Since: ${str(operation.since)},`);
  });
  writer.line("}").line();
  void ir;
}

function operationDoc(operation: Operation): string[] {
  return [
    `${exported(operation.name)} ${operation.doc ?? ""}`.trim(),
    "",
    `HTTP: ${operation.method} ${operation.path}`,
    ...(operation.since === undefined ? [] : [`Since API version ${operation.since}.`]),
    ...(operation.events === undefined ? [] : ["", "Server-sent events, read as they arrive: the request is sent by the first Next; the stream's Err reports", "errors, including the ones listed here. Close it to stop early."]),
    ...(operation.stability === "stable" ? [] : [`Stability: ${operation.stability}`]),
    ...operation.errors.map((error) => `Returns ${errorType(error.name)} for HTTP ${error.status}.`),
    `Returns *${RUNTIME}.APIError for any other non-2xx response.`,
    ...(operation.deprecated === undefined ? [] : ["", `Deprecated: ${operation.deprecated}`]),
  ];
}

function emitArgs(writer: CodeWriter, ir: Ir, operation: Operation): void {
  const path = operation.params.filter((param) => param.in === "path");
  const query = operation.params.filter((param) => param.in === "query");
  const headers = operation.params.filter((param) => param.in === "header");
  writer.line(`args := ${RUNTIME}.Args{`).indent((args) => {
    args.line(`Path: map[string]any{${path.map((param) => `${str(paramWireName(param))}: ${encode(ir, param.type, local(param.name))}`).join(", ")}},`);
    if (query.length > 0) args.line(`Query: []${RUNTIME}.QueryParam{${query.map((param) => `{Name: ${str(paramWireName(param))}, Value: ${paramValue(ir, param)}}`).join(", ")}},`);
    if (headers.length > 0) args.line(`Headers: []${RUNTIME}.QueryParam{${headers.map((param) => `{Name: ${str(paramWireName(param))}, Value: ${paramValue(ir, param)}}`).join(", ")}},`);
    const body = kindOf(operation.body);
    if (body === "json") args.line(`Body: ${encode(ir, operation.body as TypeNode, "body")},`);
    else if (body !== undefined) args.line("Body: body,");
  });
  writer.line("}");
}

function emitRaw(writer: CodeWriter, ir: Ir, operation: Operation): void {
  const name = exported(operation.name);
  const type = resultType(operation);
  const result = `${RUNTIME}.Result[${type}]`;
  doc(writer, [`${name} returns the decoded result with the response, so the HTTP status and headers are available.`]);
  writer.line(`func (r *RawClient) ${name}(${signature(operation).declaration}) (${result}, error) {`).indent((fn) => {
    emitArgs(fn, ir, operation);
    fn.line(`response, err := ${RUNTIME}.Call(ctx, r.runtime, ${specName(operation)}, args, opts...)`);
    fn.line("if err != nil {").indent((branch) => branch.line(`return ${result}{Response: response}, err`)).line("}");
    const kind = resultKind(operation);
    const optional = operation.returnsOptional === true;
    const wrap = (value: string): string => (optional ? `${RUNTIME}.Some(${value})` : value);
    if (operation.events !== undefined) {
      const decode = textEvents(operation.events) ? "nil" : decoder(ir, operation.events, `operations.${operation.name}.events`);
      fn.line(`return ${result}{Data: ${RUNTIME}.NewEventStream[${goType(operation.events)}](response, ${decode}), Response: response}, nil`);
      return;
    }
    if (kind === undefined) {
      fn.line(`return ${result}{Response: response}, nil`);
      return;
    }
    // A 204 or an empty body: no result when it is optional, the empty text for a text result, a decode error otherwise.
    if (optional || kind === "text" || (kind === "json" && operation.returnsNullable !== true)) {
      fn.line(`if ${RUNTIME}.NoContent(response) {`).indent((branch) => {
        if (optional) branch.line(`return ${result}{Response: response}, nil`);
        else if (kind === "text") branch.line(`return ${result}{Response: response}, nil`);
        else branch.line(`return ${result}{Response: response}, ${RUNTIME}.NoBodyError(response)`);
      });
      fn.line("}");
    }
    if (kind === "bytes") fn.line(`return ${result}{Data: ${wrap("response.Body")}, Response: response}, nil`);
    // The live body, handed over as it arrives (an io.ReadCloser: close it when done); never collected in memory.
    else if (kind === "stream") fn.line(`return ${result}{Data: ${wrap("response.BodyReader()")}, Response: response}, nil`);
    else if (kind === "text") fn.line(`return ${result}{Data: ${wrap("response.Text()")}, Response: response}, nil`);
    else {
      fn.line("value, err := response.JSON()");
      fn.line("if err != nil {").indent((branch) => branch.line(`return ${result}{Response: response}, err`)).line("}");
      fn.line(`data, err := ${resultDecoder(ir, operation, operation.returns as TypeNode)}(value, "$")`);
      fn.line("if err != nil {").indent((branch) => branch.line(`return ${result}{Response: response}, err`)).line("}");
      fn.line(`return ${result}{Data: ${wrap("data")}, Response: response}, nil`);
    }
  });
  writer.line("}").line();
}

const HEADER_PARSER: Readonly<Record<string, string>> = { int: "ParseInteger", int64: "ParseInteger", number: "ParseNumber", bool: "ParseBool", decimal: "ParseDecimal" };

/** <Name>Headers and Read<Name>Headers: the response headers an operation declares, typed, read from any response of the operation. */
function emitHeaders(writer: CodeWriter, operation: Operation): void {
  const headers = operation.responseHeaders;
  if (headers === undefined) return;
  const name = `${exported(operation.name)}Headers`;
  doc(writer, [`${name} are the response headers of ${exported(operation.name)}, converted to their types.`]);
  writer.line(`type ${name} struct {`).indent((body) =>
    headers.forEach((header) => {
      doc(body, header.doc === undefined ? [] : [header.doc]);
      body.line(`${exported(header.name)} ${fieldType({ type: header.type, optional: header.optional, nullable: false })}`);
    }),
  );
  writer.line("}").line();
  doc(writer, [`Read${name} reads them from a response of ${exported(operation.name)}, e.g. the Response of its raw result.`, "A required header the response lacks is a *DecodeError."]);
  writer.line(`func Read${name}(response ${RUNTIME}.Response) (${name}, error) {`).indent((fn) => {
    fn.line(`var headers ${name}`);
    headers.forEach((header, index) => {
      const parser = header.type.kind === "primitive" ? (HEADER_PARSER[header.type.name] ?? "ParseText") : "ParseText";
      const variable = `value${index}`;
      fn.line(`${variable}, err := ${RUNTIME}.ReadHeader(response, ${str(header.wire ?? header.name)}, ${header.optional}, ${RUNTIME}.${parser})`);
      fn.line("if err != nil {").indent((branch) => branch.line("return headers, err")).line("}");
      fn.line(`headers.${exported(header.name)} = ${variable}${header.optional ? "" : ".Value"}`);
    });
    fn.line("return headers, nil");
  });
  writer.line("}").line();
}

function emitMethod(writer: CodeWriter, operation: Operation): void {
  const name = exported(operation.name);
  const { declaration, call } = signature(operation);
  doc(writer, operationDoc(operation));
  if (operation.events !== undefined) {
    const type = resultType(operation);
    writer.line(`func (c *Client) ${name}(${declaration}) ${type} {`).indent((fn) => {
      fn.line(`return ${RUNTIME}.LazyEvents(func() (${type}, error) {`).indent((inner) => {
        inner.line(`result, err := c.Raw().${name}(${call})`);
        inner.line("return result.Data, err");
      });
      fn.line("})");
    });
  } else if (resultKind(operation) === undefined) {
    writer.line(`func (c *Client) ${name}(${declaration}) error {`).indent((fn) => {
      fn.line(`_, err := c.Raw().${name}(${call})`);
      fn.line("return err");
    });
  } else {
    writer.line(`func (c *Client) ${name}(${declaration}) (${resultType(operation)}, error) {`).indent((fn) => {
      fn.line(`result, err := c.Raw().${name}(${call})`);
      fn.line("return result.Data, err");
    });
  }
  writer.line("}").line();
}

/** The Go statements that set `cursor` from a page field, by how the field may be absent or null. */
function readCursor(field: Field, read: string): string[] {
  if (field.optional && field.nullable) return [`if ${read}.Set && ${read}.Value != nil {`, `\tcursor = *${read}.Value`, "}"];
  if (field.optional) return [`if ${read}.Set {`, `\tcursor = ${read}.Value`, "}"];
  if (field.nullable) return [`if ${read} != nil {`, `\tcursor = *${read}`, "}"];
  return [`cursor = ${read}`];
}

/** <Name>All: a Pager over every item of every page, fetched as Next is called (kit block pagination.iterate). */
/** <Name>AndWait: starts the work, then polls until it is done (kit block lro.wait). */
function emitWait(writer: CodeWriter, ir: Ir, operation: Operation, wait: Wait): void {
  const name = exported(operation.name);
  const type = resultType(operation);
  const poll = ir.operations.find((candidate) => candidate.name === wait.poll);
  if (poll === undefined) throw new Error(`operations.${operation.name}.wait: no operation ${wait.poll}`);
  const { declaration, call } = signature(operation);
  const retained = retainedPollParams(operation, poll, wait);
  const taken = retained.find((param) => ["c", "ctx", "opts", "first", "current", "done", "err", "params", "body"].includes(local(param.name)) && param.in === "path");
  if (taken !== undefined) throw new Error(`operations.${operation.name}.wait: parameter ${taken.name} would shadow a variable of ${name}AndWait; rename it`);
  // The poll operation's path parameters in its own order (the id from the result, the rest from this call's arguments), then its query and header parameters.
  const pollPath = poll.params.filter((param) => param.in === "path").map((param) => (param.name === wait.param ? `current.${exported(wait.from)}` : local(param.name)));
  const pollNamed = retained.filter((param) => param.in !== "path").map((param) => `${exported(param.name)}: params.${exported(param.name)}`);
  const pollArgs = ["ctx", ...pollPath, ...(named(poll).length > 0 ? [`${paramsType(poll)}{${pollNamed.join(", ")}}`] : []), "opts..."];
  doc(writer, [
    `${name}AndWait calls ${name}, then ${exported(wait.poll)} every ${wait.intervalMs} ms until ${exported(wait.field)} is ${wait.done.join(" or ")}, and returns the finished result.`,
    `It returns *${RUNTIME}.WaitTimeoutError when the work is not done within ${wait.timeoutMs} ms, and stops when ctx is done.`,
  ]);
  writer.line(`func (c *Client) ${name}AndWait(${declaration}) (${type}, error) {`).indent((fn) => {
    fn.line(`first, err := c.${name}(${call})`);
    fn.line("if err != nil {").indent((branch) => branch.line("return first, err")).line("}");
    fn.line(`done := map[string]bool{${wait.done.map((value) => `${str(value)}: true`).join(", ")}}`);
    fn.line(`return ${RUNTIME}.WaitUntil(ctx, first, func(current ${type}) (${type}, error) {`).indent((inner) => inner.line(`return c.${exported(wait.poll)}(${pollArgs.join(", ")})`));
    fn.line(`}, func(current ${type}) bool {`).indent((inner) => inner.line(`return done[string(current.${exported(wait.field)})]`));
    fn.line(`}, c.runtime.Clock, ${wait.intervalMs}, ${wait.timeoutMs})`);
  });
  writer.line("}").line();
}

function emitIterator(writer: CodeWriter, ir: Ir, operation: Operation, paginate: Pagination): void {
  const returns = operation.returns;
  const page = returns?.kind === "ref" ? ir.types.find((named) => named.name === returns.name) : undefined;
  const fields = page?.type.kind === "object" ? page.type.fields : [];
  const { item: itemNode, field: itemsField } = pagedItems(ir, operation);
  const name = exported(operation.name);
  const item = goType(itemNode);
  const pageType = resultType(operation);
  const params = paramsType(operation);
  const { declaration, call } = signature(operation);
  const fetchCall = call.replace(/\bparams\b/, "current");
  doc(writer, [`${name}All iterates over every item of every ${name} page, fetching pages as Next is called.`]);
  if (paginate.kind === "link") {
    // The Link header names the next page: the same operation is called at that URL.
    const raw = `${RUNTIME}.Result[${pageType}]`;
    writer.line(`func (c *Client) ${name}All(${declaration}) *${RUNTIME}.Pager[${item}] {`).indent((fn) => {
      fn.line(`return ${RUNTIME}.NewPager(ctx, "", func(ctx context.Context, url string) (${raw}, error) {`).indent((inner) => {
        inner.line("options := opts");
        inner.line('if url != "" {').indent((branch) => {
          branch.line(`resolved, err := ${RUNTIME}.ResolvePageURL(c.runtime.BaseURL, url, c.runtime.AllowedPaginationOrigins)`);
          branch.line("if err != nil {").indent((problem) => problem.line(`return ${raw}{}, err`)).line("}");
          branch.line(`options = append(append([]${RUNTIME}.CallOption{}, opts...), ${RUNTIME}.WithURL(resolved))`);
        }).line("}");
        inner.line(`return c.Raw().${name}(${call.replace("opts...", "options...")})`);
      });
      fn.line(`}, func(page ${raw}) []${item} {`).indent((inner) => inner.line(`return page.Data${itemsField === undefined ? "" : `.${exported(itemsField)}`}`));
      fn.line(`}, func(url string, page ${raw}, items []${item}) (string, bool) {`).indent((inner) => {
        inner.line(`next := ${RUNTIME}.NextLink(page.Response.Header("link"))`);
        inner.line('return next, next != ""');
      });
      fn.line("})");
    });
    writer.line("}").line();
    return;
  }
  // A cursor in the body walks the request body; any other pagination walks the query and header parameters.
  const inBody = paginate.kind === "cursor" && bodyCursorPath(paginate) !== undefined && operation.body !== undefined;
  const state = inBody ? { type: goType(operation.body as TypeNode), first: "body", fetch: call.replace(/\bbody\b/, "current") } : { type: params, first: "params", fetch: fetchCall };
  writer.line(`func (c *Client) ${name}All(${declaration}) *${RUNTIME}.Pager[${item}] {`).indent((fn) => {
    fn.line(`return ${RUNTIME}.NewPager(ctx, ${state.first}, func(ctx context.Context, current ${state.type}) (${pageType}, error) {`).indent((inner) => inner.line(`return c.${name}(${state.fetch})`));
    fn.line(`}, func(page ${pageType}) []${item} {`).indent((inner) => inner.line(`return page.${exported(itemsField ?? "")}`));
    fn.line(`}, func(current ${state.type}, page ${pageType}, items []${item}) (${state.type}, bool) {`).indent((inner) => {
      const cursorPath = paginate.kind === "cursor" ? bodyCursorPath(paginate) : undefined;
      const param = cursorPath === undefined ? `current.${exported(paginate.param)}` : `current.${cursorPath.map(exported).join(".")}`;
      if (paginate.kind === "after") {
        inner.line(`if !page.${exported(paginate.more)} || len(items) == 0 {`).indent((branch) => branch.line("return current, false"));
        inner.line("}");
        inner.line(`${param} = ${RUNTIME}.Some(items[len(items)-1].${exported(paginate.id)})`);
        inner.line("return current, true");
      } else if (paginate.kind === "cursor") {
        const next = fields.find((entry) => entry.name === paginate.next);
        if (next === undefined) throw new Error(`operations.${operation.name}.paginate: no field ${paginate.next}`);
        inner.line('cursor := ""');
        readCursor(next, `page.${exported(paginate.next)}`).forEach((line) => inner.line(line.replace(/^\t/, "    ").replace(/^    /, "\t")));
        inner.line(`${param} = ${RUNTIME}.Some(cursor)`);
        inner.line('return current, cursor != ""');
      } else {
        const limit = paginate.limit === undefined ? "" : ` && !(current.${exported(paginate.limit)}.Set && int64(len(items)) < current.${exported(paginate.limit)}.Value)`;
        inner.line(`${param} = ${RUNTIME}.Some(${param}.Or(0) + int64(len(items)))`);
        inner.line(`return current, len(items) > 0${limit}`);
      }
    });
    fn.line("})");
  });
  writer.line("}").line();
}

function configValue(ir: Ir, name: string): string {
  const middleware = ir.middlewares.find((candidate) => candidate.name === name);
  if (middleware === undefined) throw new Error(`unknown middleware ${name}`);
  const config = middleware.config.map((item) => `${str(item.name)}: ${item.optional ? `${RUNTIME}.OptValue(options.${exported(item.name)})` : `options.${exported(item.name)}`}`);
  return `${RUNTIME}.Entry(${str(name)}, ${goName(name)}, map[string]any{${config.join(", ")}})`;
}

function emitClient(writer: CodeWriter, ir: Ir, sdk: { readonly name: string; readonly version: string }): void {
  const config = configFields(ir);
  doc(writer, ["Options configure a Client. The zero value of an option means its default."]);
  writer.line("type Options struct {").indent((body) => {
    config.forEach((item) => {
      doc(body, item.doc === undefined ? [] : [item.doc]);
      body.line(`${exported(item.name)} ${fieldType({ type: item.type, optional: item.optional, nullable: false, credential: item.credential })}`);
    });
    doc(body, ["Server is a key of Servers; DefaultServer when empty."]);
    body.line("Server string");
    doc(body, ["BaseURL replaces the server's URL, e.g. for a proxy or a test server."]);
    body.line("BaseURL string");
    doc(body, ["Transport sends requests; net/http when nil."]);
    body.line(`Transport ${RUNTIME}.Transport`);
    doc(body, ["TimeoutMs limits each call; DefaultTimeoutMs when unset."]);
    body.line(`TimeoutMs ${RUNTIME}.Opt[int64]`);
    doc(body, ["Retry is the retry policy of every call; the zero value retries nothing. A call's WithRetry replaces it."]);
    body.line(`Retry ${RUNTIME}.RetryPolicy`);
    doc(body, ["MaxRedirects is how many redirects one attempt follows (the client follows them, not the transport); 5 when unset, Some(0) turns following off."]);
    body.line(`MaxRedirects ${RUNTIME}.Opt[int]`);
    doc(body, ["AllowedPaginationOrigins lists extra origins (scheme://host[:port]) a Link pagination URL may leave BaseURL for; same-origin is always allowed."]);
    body.line("AllowedPaginationOrigins []string");
    doc(body, ["Middleware runs after the SDK's own, in order."]);
    body.line(`Middleware []${RUNTIME}.MiddlewareEntry`);
    doc(body, ["OnEvent receives the request lifecycle events (request.start, request.retry, request.end, request.error) and every event middleware emits."]);
    body.line(`OnEvent ${RUNTIME}.EventListener`);
    doc(body, ["OnEvents are more listeners; they run after OnEvent, in order."]);
    body.line(`OnEvents []${RUNTIME}.EventListener`);
    doc(body, ["Tracer starts a span per call and sends its traceparent header, e.g. an adapter over OpenTelemetry; nil for none."]);
    body.line(`Tracer ${RUNTIME}.Tracer`);
    doc(body, ["Clock measures time and waits; the system clock when nil."]);
    body.line(`Clock ${RUNTIME}.Clock`);
    doc(body, ["Proxy routes requests through a proxy (default transport only); HTTP_PROXY and friends when empty."]);
    body.line("Proxy string");
    doc(body, ["TLSConfig configures TLS (default transport only)."]);
    body.line("TLSConfig *tls.Config");
    const versions = ir.apiVersions;
    if (versions !== undefined) {
      if (configFields(ir).some((item) => exported(item.name) === "APIVersion")) throw new Error("a middleware config field apiVersion collides with the APIVersion client option of apiVersions");
      doc(body, [`APIVersion is the API version to use, sent as ${versions.header}: ${versions.values.join(", ")}. Defaults to ${versions.values.at(-1) ?? ""}, the newest.`]);
      body.line("APIVersion string");
    }
  });
  writer.line("}").line();
  // %v of Options would print its secrets (an API key is a field); this shows them as [REDACTED].
  emitRedactedString(writer, "Options", [
    ...config.map((item) => formatArgument(item, "m")),
    `${RUNTIME}.ShownField("Server", m.Server)`,
    `${RUNTIME}.ShownField("BaseURL", m.BaseURL)`,
    `${RUNTIME}.ShownField("TimeoutMs", m.TimeoutMs)`,
    `${RUNTIME}.ShownField("Retry", m.Retry)`,
    `${RUNTIME}.ShownField("MaxRedirects", m.MaxRedirects)`,
    `${RUNTIME}.ShownField("Proxy", m.Proxy)`,
    ...(ir.apiVersions === undefined ? [] : [`${RUNTIME}.ShownField("APIVersion", m.APIVersion)`]),
  ]);

  const opLevel = [...new Set(ir.operations.flatMap((operation) => operation.use))].sort();
  doc(writer, [`Client ${ir.doc ?? ir.name}`.trim(), "", "Safe for concurrent use: build one and share it."]);
  writer.line("type Client struct {").indent((body) => body.line(`runtime *${RUNTIME}.Runtime`).line(`owned *${RUNTIME}.HTTPTransport`)).line("}").line();
  doc(writer, ["RawClient has the same operations, returning the response too."]);
  writer.line("type RawClient struct {").indent((body) => body.line(`runtime *${RUNTIME}.Runtime`)).line("}").line();
  doc(writer, ["NewClient builds a client; it fails for an unknown server or an invalid proxy URL."]);
  writer.line("func NewClient(options Options) (*Client, error) {").indent((fn) => {
    fn.line("server := options.Server");
    fn.line("if server == \"\" {").indent((branch) => branch.line("server = DefaultServer")).line("}");
    fn.line("baseURL := options.BaseURL");
    fn.line("if baseURL == \"\" {").indent((branch) => {
      branch.line("url, ok := Servers[server]");
      branch.line("if !ok {").indent((inner) => inner.line('return nil, fmt.Errorf("unknown server %q", server)')).line("}");
      branch.line("baseURL = url");
    });
    fn.line("}");
    fn.line("transport := options.Transport");
    fn.line(`var owned *${RUNTIME}.HTTPTransport`);
    fn.line("if transport == nil {").indent((branch) => {
      branch.line(`created, err := ${RUNTIME}.NewHTTPTransport(options.Proxy, options.TLSConfig)`);
      branch.line("if err != nil {").indent((inner) => inner.line("return nil, err")).line("}");
      branch.line("transport, owned = created, created");
    });
    fn.line("}");
    fn.line("clock := options.Clock");
    fn.line("if clock == nil {").indent((branch) => branch.line(`clock = ${RUNTIME}.SystemClock()`)).line("}");
    fn.line("timeout := options.TimeoutMs");
    fn.line("if !timeout.Set {").indent((branch) => branch.line(`timeout = ${RUNTIME}.Some[int64](DefaultTimeoutMs)`)).line("}");
    fn.line(`var listeners []${RUNTIME}.EventListener`);
    fn.line("if options.OnEvent != nil {").indent((branch) => branch.line("listeners = append(listeners, options.OnEvent)")).line("}");
    fn.line("listeners = append(listeners, options.OnEvents...)");
    if (ir.apiVersions !== undefined) {
      fn.line("apiVersion := options.APIVersion");
      fn.line('if apiVersion == "" {').indent((branch) => branch.line(`apiVersion = ${str(ir.apiVersions?.values.at(-1) ?? "")}`)).line("}");
    }
    fn.line(`runtime := &${RUNTIME}.Runtime{`).indent((fields) => {
      fields.line("BaseURL: baseURL,");
      fields.line("Transport: transport,");
      fields.line("Clock: clock,");
      fields.line(`State: ${RUNTIME}.NewState(clock),`);
      fields.line(`Middleware: []${RUNTIME}.MiddlewareEntry{${ir.use.map((name) => configValue(ir, name)).join(", ")}},`);
      fields.line(`Registry: map[string]${RUNTIME}.MiddlewareEntry{${opLevel.map((name) => `${str(name)}: ${configValue(ir, name)}`).join(", ")}},`);
      fields.line("UserMiddleware: options.Middleware,");
      fields.line("Listeners: listeners,");
      fields.line("Tracer: options.Tracer,");
      fields.line("TimeoutMs: timeout,");
      fields.line("Retry: options.Retry,");
      fields.line("MaxRedirects: options.MaxRedirects,");
      fields.line("AllowedPaginationOrigins: options.AllowedPaginationOrigins,");
      fields.line(`SDK: ${RUNTIME}.SdkInfo{Name: ${str(sdk.name)}, Version: ${str(sdk.version)}, Language: "go"},`);
      const versions = ir.apiVersions;
      if (versions !== undefined) fields.line(`APIVersion: &${RUNTIME}.APIVersion{Header: ${str(versions.header)}, Value: apiVersion, Values: []string{${versions.values.map(str).join(", ")}}},`);
    });
    fn.line("}");
    fn.line("return &Client{runtime: runtime, owned: owned}, nil");
  });
  writer.line("}").line();
  doc(writer, ["Close releases the idle connections of the transport the client created itself. A Transport passed in Options is the caller's to close.", "Calls in flight are not interrupted, and the client can still be used afterwards; it is safe to call more than once."]);
  writer.line("func (c *Client) Close() error {").indent((fn) => {
    fn.line("if c.owned == nil {").indent((branch) => branch.line("return nil")).line("}");
    fn.line("return c.owned.Close()");
  }).line("}").line();
  doc(writer, ["Raw gives the operations that also return the response."]);
  writer.line("func (c *Client) Raw() *RawClient {").indent((fn) => fn.line("return &RawClient{runtime: c.runtime}")).line("}").line();
}

/** Method names a Client already has; an operation with one of them would not compile. */
const TAKEN = ["Raw", "Close"];

export function emitClientFile(ir: Ir, header: string, pkg: string, module: string, sdk: { readonly name: string; readonly version: string }): string {
  ir.operations.forEach((operation) => {
    if (TAKEN.includes(exported(operation.name))) throw new Error(`operation ${operation.name} would clash with the client's ${exported(operation.name)} method; rename the operation`);
  });
  const body = go();
  doc(body, ["Servers are the API's servers by name."]);
  body.line("var Servers = map[string]string{").indent((servers) => ir.servers.forEach((server) => servers.line(`${str(server.name)}: ${str(server.url)},`))).line("}").line();
  doc(body, ["DefaultServer is used when Options.Server is empty."]);
  body.line(`const DefaultServer = ${str(ir.defaultServer)}`).line();
  doc(body, ["DefaultTimeoutMs limits a call when Options.TimeoutMs is unset."]);
  body.line("const DefaultTimeoutMs = 60000").line();
  ir.operations.forEach((operation) => emitParams(body, operation));
  ir.operations.forEach((operation) => emitSpec(body, ir, operation));
  emitClient(body, ir, sdk);
  ir.operations.forEach((operation) => {
    emitMethod(body, operation);
    if (operation.paginate !== undefined) emitIterator(body, ir, operation, operation.paginate);
    if (operation.wait !== undefined) emitWait(body, ir, operation, operation.wait);
  });
  ir.operations.forEach((operation) => emitRaw(body, ir, operation));
  ir.operations.forEach((operation) => emitHeaders(body, operation));
  const text = body.toString();

  const imports = ["context", "crypto/tls", "fmt", ...(/\bbytes\./.test(text) ? ["bytes"] : []), ...(/\bio\./.test(text) ? ["io"] : []), runtimeImport(module)].sort();
  const writer = go().line(header).line(`package ${pkg}`).line().line("import (");
  writer.indent((block) => imports.forEach((path) => block.line(str(path))));
  writer.line(")").line();
  writer.line("var _ = context.Background").line();
  return `${writer.toString()}${text}`;
}
