// Client.cs: Options, Client (one async method per operation), RawClient, the params classes, the operation specs and an
// exception class per declared error.

import type { CodeWriter } from "@sdkloom/codegen";
import { bodyCursorModels, bodyCursorPath, pagedItems, paramWireName, retainedPollParams, textResult, type Field, type Ir, type Operation, type Pagination, type TypeNode, type Wait } from "@sdkloom/ir";
import { csharpName } from "@sdkloom/transpile";
import { describeArgument, emitRedactedToString, propertyName } from "./emit-models.ts";
import { csharp, csType, decode, decodeNullable, decoder, doc, encoder, fieldType, initializer, paramEncoder, pascal, pathParamName, str, typeName } from "./names.ts";

/** Options every client has besides middleware configuration. */
export const CLIENT_OPTIONS = ["Server", "BaseUrl", "Transport", "TimeoutMs", "Middleware", "OnEvent", "OnEvents", "Tracer", "Clock", "ClientCertificates", "TrustedRoots"];

export function configFields(ir: Ir): Field[] {
  const fields = new Map<string, Field>();
  for (const middleware of ir.middlewares) {
    for (const item of middleware.config) {
      if (CLIENT_OPTIONS.includes(pascal(item.name))) throw new Error(`config field ${item.name} of middleware ${middleware.name} collides with a client option`);
      if (!fields.has(item.name)) fields.set(item.name, item);
    }
  }
  return [...fields.values()];
}

/** The type of a config option: a credential field is a Credential (text or a provider function), any other field its model type. */
export function optionType(ir: Ir, item: Pick<Field, "type" | "optional" | "credential">): string {
  if (item.credential === true) return item.optional ? "Credential?" : "Credential";
  return fieldType(ir, { type: item.type, optional: item.optional, nullable: false });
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

/** What an operation's data is: byte[] for bytes, a Stream read as it arrives for a stream, string for text, the decoded type, or nothing; nullable when it may be absent. */
export function resultType(ir: Ir, operation: Operation): string | undefined {
  if (operation.events !== undefined) return `IAsyncEnumerable<ServerSentEvent<${csType(ir, operation.events)}>>`;
  const kind = resultKind(operation);
  if (kind === undefined) return undefined;
  const type = kind === "json" ? fieldType(ir, { type: operation.returns as TypeNode, optional: false, nullable: operation.returnsNullable === true }) : kind === "text" ? "string" : kind === "stream" ? "System.IO.Stream" : "byte[]";
  return operation.returnsOptional === true ? `${type}?` : type;
}

/** The type of the value a mock takes: the result itself, even when it may be absent (that is ReturnsNothing()). */
export function mockResultType(ir: Ir, operation: Operation): string | undefined {
  const type = resultType(ir, operation);
  return type !== undefined && operation.returnsOptional === true && operation.events === undefined ? type.slice(0, -1) : type;
}

/** An event stream whose data stays text: no decoder, the data is a string. */
export function textEvents(node: TypeNode): boolean {
  return node.kind === "primitive" && node.name === "string";
}

export function paramsType(operation: Operation): string {
  return `${pascal(operation.name)}Params`;
}

export function methodName(operation: Operation): string {
  return `${pascal(operation.name)}Async`;
}

export function exceptionName(error: string): string {
  return `${pascal(error)}Exception`;
}

function named(operation: Operation): Operation["params"] {
  return operation.params.filter((param) => param.in !== "path");
}

/** Path parameters, the body, then the params object (optional when every named parameter is). */
export function signature(ir: Ir, operation: Operation): { parameters: string[]; call: string[] } {
  const path = operation.params.filter((param) => param.in === "path");
  const parameters = path.map((param) => `${csType(ir, param.type)} ${pathParamName(param.name)}`);
  const call = path.map((param) => pathParamName(param.name));
  if (operation.body !== undefined) {
    const kind = kindOf(operation.body);
    parameters.push(`${kind === "json" || kind === "multipart" ? csType(ir, operation.body) : kind === "stream" ? "System.IO.Stream" : "byte[]"} body`);
    call.push("body");
  }
  if (named(operation).length > 0) {
    const optional = named(operation).every((param) => param.optional);
    parameters.push(`${paramsType(operation)}${optional ? "? parameters = null" : " parameters"}`);
    call.push("parameters");
  }
  return { parameters, call };
}

function emitParams(writer: CodeWriter, ir: Ir, operation: Operation): void {
  if (named(operation).length === 0) return;
  doc(writer, [`The query and header parameters of ${methodName(operation)}.`]);
  writer.line(`public partial class ${paramsType(operation)}`).line("{").indent((body) => {
    named(operation).forEach((param, index) => {
      if (index > 0) body.line();
      doc(body, param.doc === undefined ? [] : [param.doc]);
      const presence = { type: param.type, optional: param.optional, nullable: false };
      body.line(`public ${fieldType(ir, presence)} ${pascal(param.name)} { get; set; }${initializer(ir, presence)}`);
    });
    body.line();
    doc(body, ["A copy, e.g. to change one parameter for the next call."]);
    body.line(`public ${paramsType(operation)} Copy() => (${paramsType(operation)})MemberwiseClone();`);
  });
  writer.line("}").line();
}

const KIND: Readonly<Record<"json" | "bytes" | "stream" | "multipart" | "form" | "text", string>> = {
  json: "BodyKind.Json",
  bytes: "BodyKind.Bytes",
  stream: "BodyKind.Stream",
  multipart: "BodyKind.Multipart",
  form: "BodyKind.Form",
  text: "BodyKind.Text",
};

function specName(operation: Operation): string {
  return `${pascal(operation.name)}Spec`;
}

function emitSpec(writer: CodeWriter, operation: Operation): void {
  const body = operation.form === true ? "form" : kindOf(operation.body);
  const result = resultKind(operation);
  const errors = operation.errors.map((error) => `[${error.status}] = (status, body, response) => new ${exceptionName(error.name)}(status, body, response)`);
  writer.line(`private static readonly OperationSpec ${specName(operation)} = new OperationSpec(`).indent((spec) => {
    spec.line(`${str(operation.name)},`);
    spec.line(`${str(operation.method)},`);
    spec.line(`${str(operation.path)},`);
    spec.line(`${body === undefined ? "null" : KIND[body]},`);
    spec.line(`${operation.events !== undefined ? "BodyKind.Events" : result === undefined ? "null" : KIND[result]},`);
    spec.line(`new Dictionary<int, ErrorFactory> {${errors.length === 0 ? "" : ` ${errors.join(", ")} `}},`);
    const extra = [
      ...(operation.since === undefined ? [] : [str(operation.since)]),
      ...(operation.contentType === undefined ? [] : [`contentType: ${str(operation.contentType)}`]),
      ...(operation.accept === undefined ? [] : [`accept: ${str(operation.accept)}`]),
      ...(operation.skip === undefined || operation.skip.length === 0 ? [] : [`skip: new string[] { ${operation.skip.map(str).join(", ")} }`]),
    ];
    spec.line(`new string[] {${operation.use.length === 0 ? "" : ` ${operation.use.map(str).join(", ")} `}}${extra.map((part) => `, ${part}`).join("")});`);
  });
  writer.line();
}

function operationDoc(operation: Operation): string[] {
  return [
    operation.doc ?? pascal(operation.name),
    "",
    `HTTP: ${operation.method} ${operation.path}`,
    ...(operation.since === undefined ? [] : [`Since API version ${operation.since}.`]),
    ...(operation.events === undefined ? [] : [`Server-sent events, read as they arrive: await foreach (var item in client.${methodName(operation)}(...)). The request is sent when iteration starts.`]),
    ...(operation.stability === "stable" ? [] : [`Stability: ${operation.stability}`]),
    ...operation.errors.map((error) => `Throws ${exceptionName(error.name)} for HTTP ${error.status}.`),
    "Throws ApiException for any other non-2xx response, TransportException when there is no response.",
  ];
}

function pairs(entries: readonly string[]): string {
  return entries.length === 0 ? "None" : `new[] { ${entries.join(", ")} }`;
}

function emitRaw(writer: CodeWriter, ir: Ir, operation: Operation): void {
  const type = resultType(ir, operation);
  const { parameters } = signature(ir, operation);
  const returns = type === undefined ? "Task<HttpResponse>" : `Task<RawResult<${type}>>`;
  doc(writer, [`${methodName(operation)} with the response, so the HTTP status and headers are available; options change this call.`]);
  if (operation.deprecated !== undefined) writer.line(`[Obsolete(${str(operation.deprecated)})]`);
  const all = [...parameters, "CallOptions? options = null", "CancellationToken cancellationToken = default"];
  writer.line(`public async ${returns} ${methodName(operation)}(${all.join(", ")})`).line("{").indent((fn) => {
    if (named(operation).length > 0) fn.line(`var named = parameters ?? new ${paramsType(operation)}();`);
    const value = (param: Operation["params"][number]): string => `P(${str(paramWireName(param))}, ${paramEncoder(ir, param, `named.${pascal(param.name)}`)})`;
    const path = operation.params.filter((param) => param.in === "path").map((param) => `P(${str(paramWireName(param))}, ${encoder(ir, param.type, pathParamName(param.name))})`);
    const query = operation.params.filter((param) => param.in === "query").map(value);
    const headers = operation.params.filter((param) => param.in === "header").map(value);
    const kind = kindOf(operation.body);
    const parts = (operation.multipart ?? []).map((part) => `new PartSpec(${str(part.name)}, ${part.file}, ${part.optional}${part.contentType === undefined ? "" : `, ${str(part.contentType)}`})`);
    const multipart = parts.length > 0 ? `body.Check(new[] { ${parts.join(", ")} }).ToBody()` : "body.ToBody()";
    const json = (): string => (operation.form === true ? `FormBody.Encode(${encoder(ir, operation.body as TypeNode, "body")})` : `Js.Utf8(${encoder(ir, operation.body as TypeNode, "body")}.ToJsonString())`);
    // A stream body goes to the transport as a stream, read as it is sent.
    const body = kind === undefined ? "null" : kind === "json" ? json() : kind === "multipart" ? multipart : kind === "stream" ? "null, body" : "body";
    fn.line(`var args = new CallArgs(${pairs(path)}, ${pairs(query)}, ${pairs(headers)}, ${body});`);
    fn.line(`var response = await Call.Send(_runtime, ${specName(operation)}, args, options, cancellationToken).ConfigureAwait(false);`);
    const result = resultKind(operation);
    const optional = operation.returnsOptional === true;
    if (operation.events !== undefined) {
      const data = csType(ir, operation.events);
      const decode = textEvents(operation.events) ? "null" : decoder(ir, operation.events, `operations.${operation.name}.events`);
      fn.line(`return new RawResult<${type ?? ""}>(EventStreams.Read<${data}>(response, ${decode}, cancellationToken), response);`);
      return;
    }
    if (result === undefined) {
      fn.line("return response;");
      return;
    }
    if (result === "stream") {
      // The body as it arrives, never read here: only a 204 or 205 tells an optional stream result is absent.
      if (optional) fn.line("if (response.Status == 204 || response.Status == 205)").line("{").indent((branch) => branch.line(`return new RawResult<${type ?? ""}>(default, response);`)).line("}");
      fn.line(`return new RawResult<${type ?? ""}>(response.OpenBody(), response);`);
      return;
    }
    // A 204 or an empty body: no result when it is optional, the empty text for a text result, a decode error otherwise.
    if (optional) fn.line("if (Call.NoContent(response))").line("{").indent((branch) => branch.line(`return new RawResult<${type ?? ""}>(default, response);`)).line("}");
    else if (result === "text") fn.line("if (Call.NoContent(response))").line("{").indent((branch) => branch.line("return new RawResult<string>(string.Empty, response);")).line("}");
    else if (result === "json" && operation.returnsNullable !== true) fn.line("if (Call.NoContent(response))").line("{").indent((branch) => branch.line("throw Call.NoBodyError(response);")).line("}");
    if (result === "text") fn.line(`return new RawResult<${type ?? ""}>(response.Text(), response);`);
    else if (result !== "json") fn.line(`return new RawResult<${type ?? ""}>(response.Body, response);`);
    else {
      const read = operation.returnsNullable === true ? decodeNullable : decode;
      fn.line(`return new RawResult<${type ?? ""}>(${read(ir, operation.returns as TypeNode, `operations.${operation.name}.returns`, "response.Json()", '"$"')}, response);`);
    }
  });
  writer.line("}").line();
}

const HEADER_READER: Readonly<Record<string, string>> = { int: "Integer", int64: "Integer", number: "Number", bool: "Bool", decimal: "Decimal" };

/** <Name>Headers: the response headers an operation declares, typed, read from any response of the operation. */
function emitHeaders(writer: CodeWriter, ir: Ir, operation: Operation): void {
  const headers = operation.responseHeaders;
  if (headers === undefined) return;
  const name = `${pascal(operation.name)}Headers`;
  doc(writer, [`The response headers of ${methodName(operation)}, converted to their types.`, "A required header the response lacks is a DecodeException; an optional one is null."]);
  writer.line(`public sealed class ${name}`).line("{").indent((body) => {
    body.line(`private ${name}(HttpResponse response)`).line("{").indent((fn) =>
      headers.forEach((header) => {
        const reader = header.type.kind === "primitive" ? (HEADER_READER[header.type.name] ?? "Text") : "Text";
        fn.line(`${pascal(header.name)} = ResponseHeaders.${header.optional ? "Optional" : ""}${reader}(response, ${str(header.wire ?? header.name)});`);
      }),
    ).line("}").line();
    doc(body, [`Reads the headers from a response of ${methodName(operation)}, e.g. the Response of its raw result.`]);
    body.line(`public static ${name} From(HttpResponse response) => new ${name}(response);`);
    headers.forEach((header) => {
      body.line();
      doc(body, header.doc === undefined ? [] : [header.doc]);
      body.line(`public ${csType(ir, header.type)}${header.optional ? "?" : ""} ${pascal(header.name)} { get; }`);
    });
  });
  writer.line("}").line();
}

function emitMethod(writer: CodeWriter, ir: Ir, operation: Operation): void {
  const type = resultType(ir, operation);
  const { parameters, call } = signature(ir, operation);
  doc(writer, [...operationDoc(operation), "options changes this call: its timeout, headers, retry policy and idempotency key."]);
  if (operation.deprecated !== undefined) writer.line(`[Obsolete(${str(operation.deprecated)})]`);
  const all = [...parameters, "CallOptions? options = null", "CancellationToken cancellationToken = default"];
  const raw = `Raw.${methodName(operation)}(${[...call, "options", "cancellationToken"].join(", ")})`;
  if (operation.events !== undefined) {
    // An async iterator: the request is sent when iteration starts.
    const events = all.map((parameter) => (parameter.startsWith("CancellationToken ") ? `[EnumeratorCancellation] ${parameter}` : parameter));
    writer.line(`public async ${type ?? ""} ${methodName(operation)}(${events.join(", ")})`).line("{").indent((fn) => {
      fn.line(`var result = await ${raw}.ConfigureAwait(false);`);
      fn.line("await foreach (var item in result.Data.ConfigureAwait(false))").line("{").indent((loop) => loop.line("yield return item;")).line("}");
    });
    writer.line("}").line();
    return;
  }
  if (type === undefined) {
    writer.line(`public Task ${methodName(operation)}(${all.join(", ")}) => ${raw};`).line();
    return;
  }
  writer.line(`public async Task<${type}> ${methodName(operation)}(${all.join(", ")}) => (await ${raw}.ConfigureAwait(false)).Data;`).line();
}

/** <Name>AndWaitAsync: starts the work, then polls until it is done (kit block lro.wait). */
function emitWait(writer: CodeWriter, ir: Ir, operation: Operation, wait: Wait): void {
  const type = resultType(ir, operation) ?? "";
  const poll = ir.operations.find((candidate) => candidate.name === wait.poll);
  if (poll === undefined) throw new Error(`operations.${operation.name}.wait: no operation ${wait.poll}`);
  const { parameters, call } = signature(ir, operation);
  const returned = operation.returns?.kind === "ref" ? operation.returns.name : "";
  const read = (field: string): string => `current.${propertyName(returned, field)}`;
  const retained = retainedPollParams(operation, poll, wait);
  const taken = retained.find((param) => param.in === "path" && ["first", "done", "current", "token", "parameters", "cancellationToken"].includes(pathParamName(param.name)));
  if (taken !== undefined) throw new Error(`operations.${operation.name}.wait: parameter ${taken.name} would shadow a variable of ${pascal(operation.name)}AndWaitAsync; rename it`);
  // The poll operation's path parameters in its own order (the id from the result, the rest from this call's arguments), then its query and header parameters.
  const pollPath = poll.params.filter((param) => param.in === "path").map((param) => (param.name === wait.param ? read(wait.from) : pathParamName(param.name)));
  const pollNamed = retained.filter((param) => param.in !== "path");
  const optionalParams = named(operation).every((param) => param.optional);
  const pollParams = pollNamed.length === 0 ? [] : [`new ${paramsType(poll)} { ${pollNamed.map((param) => `${pascal(param.name)} = parameters${optionalParams && !param.optional ? "!" : optionalParams ? "?" : ""}.${pascal(param.name)}`).join(", ")} }`];
  doc(writer, [
    `${methodName(operation)}, then ${methodName(poll)} every ${wait.intervalMs} ms until ${wait.field} is ${wait.done.join(" or ")}; the finished result.`,
    `Throws WaitTimeoutException when the work is not done within ${wait.timeoutMs} ms.`,
  ]);
  writer.line(`public async Task<${type}> ${pascal(operation.name)}AndWaitAsync(${[...parameters, "CancellationToken cancellationToken = default"].join(", ")})`).line("{").indent((fn) => {
    fn.line(`var first = await ${methodName(operation)}(${[...call, "cancellationToken: cancellationToken"].join(", ")}).ConfigureAwait(false);`);
    fn.line(`var done = new[] { ${wait.done.map(str).join(", ")} };`);
    fn.line(`return await Waits.Until(first, (current, token) => ${methodName(poll)}(${[...pollPath, ...pollParams, "cancellationToken: token"].join(", ")}), current => Array.IndexOf(done, ${read(wait.field)}) >= 0, Raw.Clock, ${wait.intervalMs}, ${wait.timeoutMs}, cancellationToken).ConfigureAwait(false);`);
  });
  writer.line("}").line();
}

/** The request body with the cursor set: each model on the path to it is copied field by field (the caller's body is never changed). */
function withCursorModel(ir: Ir, models: readonly string[], path: readonly string[]): string {
  const nest = (prefix: string, index: number): string => {
    const model = models[index] as string;
    const fields = ir.types.find((named) => named.name === model)?.type;
    if (fields?.kind !== "object") throw new Error(`no model ${model}`);
    const copied = fields.fields.map((field) => {
      const property = propertyName(model, field.name);
      if (field.name !== path[index]) return `${property} = ${prefix}.${property}`;
      return `${property} = ${index === path.length - 1 ? "cursor" : nest(`${prefix}.${property}`, index + 1)}`;
    });
    return `new ${typeName(model)} { ${[...copied, `ExtraFields = ${prefix}.ExtraFields`].join(", ")} }`;
  };
  return nest("current", 0);
}

/** <Name>AllAsync: every item of every page, fetched as the caller iterates (kit block pagination.iterate). */
function emitIterator(writer: CodeWriter, ir: Ir, operation: Operation, paginate: Pagination): void {
  const returns = operation.returns;
  const page = returns?.kind === "ref" ? ir.types.find((named) => named.name === returns.name) : undefined;
  const fields = page?.type.kind === "object" ? page.type.fields : [];
  const { item: itemNode, field: itemsField } = pagedItems(ir, operation);
  const item = csType(ir, itemNode);
  const params = paramsType(operation);
  const { parameters, call } = signature(ir, operation);
  // A cursor in the body walks the request body; any other pagination walks the query and header parameters.
  const bodyPath = paginate.kind === "cursor" ? bodyCursorPath(paginate) : undefined;
  const inBody = bodyPath !== undefined && operation.body !== undefined;
  const state = inBody ? { type: csType(ir, operation.body as TypeNode), first: "body" } : { type: params, first: `parameters ?? new ${params}()` };
  const fetchArgs = [...call.map((arg) => (arg === (inBody ? "body" : "parameters") ? "current" : arg)), "cancellationToken: token"];
  const property = (name: string): string => propertyName(page?.name ?? "", name);
  const name = `${pascal(operation.name)}AllAsync`;
  doc(writer, [`Every item of every ${pascal(operation.name)} page, fetched as you iterate: await foreach (var item in client.${name}(...)).`]);
  if (operation.deprecated !== undefined) writer.line(`[Obsolete(${str(operation.deprecated)})]`);
  if (paginate.kind === "link") {
    // The Link header names the next page: the same operation is called at that URL ("" is the first page).
    const raw = `RawResult<${resultType(ir, operation) ?? ""}>`;
    writer.line(`public IAsyncEnumerable<${item}> ${name}(${[...parameters, "CancellationToken cancellationToken = default"].join(", ")}) =>`).indent((body) => {
      body.line("Pages.Iterate(").indent((args) => {
        args.line('"",');
        args.line(`(url, token) => Raw.${methodName(operation)}(${[...call, 'url.Length == 0 ? null : new CallOptions { Url = Links.ResolvePage(_runtime.BaseUrl, url, _runtime.AllowedPaginationOrigins) }', "token"].join(", ")}),`);
        args.line(`(${raw} page) => page.Data${itemsField === undefined ? "" : `.${property(itemsField)}`},`);
        args.line(`(url, page, items) => Links.Next(page.Response.Header("link")) is string next ? new Maybe<string>(next) : default,`);
        args.line("cancellationToken);");
      });
    });
    writer.line();
    return;
  }
  writer.line(`public IAsyncEnumerable<${item}> ${name}(${[...parameters, "CancellationToken cancellationToken = default"].join(", ")}) =>`).indent((body) => {
    body.line("Pages.Iterate(").indent((args) => {
      args.line(`${state.first},`);
      args.line(`(current, token) => ${methodName(operation)}(${fetchArgs.join(", ")}),`);
      args.line(`page => page.${property(itemsField ?? "")},`);
      args.line("(current, page, items) =>").line("{").indent((fn) => {
        const param = `following.${pascal(paginate.param)}`;
        if (paginate.kind === "after") {
          const itemName = itemNode.kind === "ref" ? itemNode.name : "";
          fn.line(`if (!page.${property(paginate.more)} || items.Count == 0)`).line("{").indent((branch) => branch.line(`return default(Maybe<${state.type}>);`)).line("}").line();
          fn.line("var following = current.Copy();");
          fn.line(`${param} = items[items.Count - 1].${propertyName(itemName, paginate.id)};`);
        } else if (paginate.kind === "cursor") {
          const next = fields.find((entry) => entry.name === paginate.next);
          if (next === undefined) throw new Error(`operations.${operation.name}.paginate: no field ${paginate.next}`);
          const read = `page.${property(paginate.next)}`;
          fn.line(`var cursor = ${next.optional && next.nullable ? `${read}.IsSet ? ${read}.Value : null` : read};`);
          fn.line("if (string.IsNullOrEmpty(cursor))").line("{").indent((branch) => branch.line(`return default(Maybe<${state.type}>);`)).line("}").line();
          if (bodyPath === undefined) {
            fn.line("var following = current.Copy();");
            fn.line(`${param} = cursor;`);
          } else {
            fn.line(`var following = ${withCursorModel(ir, bodyCursorModels(ir, operation, bodyPath), bodyPath)};`);
          }
        } else {
          const limit = paginate.limit === undefined ? "" : ` || (current.${pascal(paginate.limit)}.HasValue && items.Count < current.${pascal(paginate.limit)}.Value)`;
          fn.line(`if (items.Count == 0${limit})`).line("{").indent((branch) => branch.line(`return default(Maybe<${state.type}>);`)).line("}").line();
          fn.line("var following = current.Copy();");
          fn.line(`${param} = (current.${pascal(paginate.param)} ?? 0) + items.Count;`);
        }
        fn.line(`return new Maybe<${state.type}>(following);`);
      });
      args.line("},");
      args.line("cancellationToken);");
    });
  });
  writer.line();
}

function configEntry(ir: Ir, name: string): string {
  const middleware = ir.middlewares.find((candidate) => candidate.name === name);
  if (middleware === undefined) throw new Error(`unknown middleware ${name}`);
  const config = middleware.config.filter((item) => item.credential !== true).map((item) => `P(${str(item.name)}, ${paramEncoder(ir, item, `settings.${pascal(item.name)}`)})`);
  // Credentials stay as given; the kit resolves them to text before every request the middleware handles.
  const credentials = middleware.config.filter((item) => item.credential === true).map((item) => `new KeyValuePair<string, Credential?>(${str(item.name)}, settings.${pascal(item.name)})`);
  const extra = credentials.length === 0 ? "" : `, new KeyValuePair<string, Credential?>[] { ${credentials.join(", ")} }`;
  return `MiddlewareEntry.Of(${str(name)}, Middlewares.${csharpName(name)}, ${pairs(config)}${extra})`;
}

function emitOptions(writer: CodeWriter, ir: Ir): void {
  const reserved = configFields(ir).find((item) => ["Retry", "MaxRedirects"].includes(pascal(item.name)));
  if (reserved !== undefined) throw new Error(`a middleware config field ${reserved.name} collides with the ${pascal(reserved.name)} client option; rename the field`);
  doc(writer, ["How a Client is configured; set what you need."]);
  writer.line("public partial class Options").line("{").indent((body) => {
    configFields(ir).forEach((item) => {
      doc(body, item.doc === undefined ? [] : [item.doc]);
      const presence = { type: item.type, optional: item.optional, nullable: false };
      body.line(`public ${optionType(ir, item)} ${pascal(item.name)} { get; set; }${initializer(ir, presence)}`).line();
    });
    const option = (lines: string[], declaration: string): void => {
      doc(body, lines);
      body.line(declaration).line();
    };
    option(["A key of Client.Servers; Client.DefaultServer when null."], "public string? Server { get; set; }");
    option(["Replaces the server's URL, e.g. for a proxy or a test server."], "public string? BaseUrl { get; set; }");
    option(["Sends requests; an HttpClientTransport of its own (no redirects) when null, which Dispose releases. Wrap your own HttpClient in HttpClientTransport to change proxies or TLS; a transport you pass is yours to dispose."], "public ITransport? Transport { get; set; }");
    option(["Client certificates for mutual TLS, offered to the server by the default transport. Ignored when Transport is set."], "public System.Security.Cryptography.X509Certificates.X509Certificate2Collection? ClientCertificates { get; set; }");
    option(["Certificate authorities that must have issued the server's certificate, instead of the system's, for the default transport. Ignored when Transport is set."], "public System.Security.Cryptography.X509Certificates.X509Certificate2Collection? TrustedRoots { get; set; }");
    option(["Limits each call; Client.DefaultTimeoutMs when null."], "public long? TimeoutMs { get; set; }");
    option(["Retries a call is given up to: off (MaxRetries 0) unless set. CallOptions.Retry replaces it for one call."], "public RetryPolicy? Retry { get; set; }");
    option(["How many redirects one attempt follows (301, 302, 303, 307, 308); 0 follows none."], "public int MaxRedirects { get; set; } = Redirects.DefaultMaxRedirects;");
    option(["Extra origins (scheme://host[:port]) a Link pagination URL may leave BaseUrl for. Same-origin is always allowed."], "public IReadOnlyList<string> AllowedPaginationOrigins { get; set; } = Array.Empty<string>();");
    option(["Runs after the SDK's own middleware, in order."], "public IReadOnlyList<MiddlewareEntry> Middleware { get; set; } = Array.Empty<MiddlewareEntry>();");
    option(["Receives the request lifecycle events (request.start, request.retry, request.end, request.error) and every event middleware emits. Combine several handlers with += and each stays a listener of its own."], "public EventListener? OnEvent { get; set; }");
    option(["More listeners; they run after OnEvent, in order."], "public IReadOnlyList<EventListener> OnEvents { get; set; } = Array.Empty<EventListener>();");
    option(["Starts a span per call and sends its traceparent header, e.g. an adapter over System.Diagnostics.ActivitySource or OpenTelemetry; null for none."], "public ITracer? Tracer { get; set; }");
    doc(body, ["Measures time and waits; the system clock when null."]);
    body.line("public IClock? Clock { get; set; }");
    const versions = ir.apiVersions;
    if (versions !== undefined) {
      if (configFields(ir).some((item) => pascal(item.name) === "ApiVersion")) throw new Error("a middleware config field apiVersion collides with the ApiVersion client option of apiVersions");
      body.line();
      doc(body, [`The API version to use, sent as ${versions.header}: ${versions.values.join(", ")}. Defaults to ${versions.values.at(-1) ?? ""}, the newest.`]);
      body.line("public string? ApiVersion { get; set; }");
    }
    // Options holds the middleware configuration, API keys among it; its ToString shows secrets as [REDACTED].
    body.line();
    emitRedactedToString(body, "Options", [
      ...configFields(ir).map((item) => describeArgument(item, pascal(item.name))),
      '("Server", Server)',
      '("BaseUrl", BaseUrl)',
      '("TimeoutMs", TimeoutMs)',
      ...(ir.apiVersions === undefined ? [] : ['("ApiVersion", ApiVersion)']),
    ]);
  });
  writer.line("}").line();
}

function emitClient(writer: CodeWriter, ir: Ir, sdk: { readonly name: string; readonly version: string }): void {
  const opLevel = [...new Set(ir.operations.flatMap((operation) => operation.use))].sort();
  doc(writer, [ir.doc ?? ir.name, "", "Thread-safe: build one and share it. Dispose it when done: it releases the connections of the transport it made."]);
  writer.line("public partial class Client : IDisposable").line("{").indent((body) => {
    body.line("private static readonly KeyValuePair<string, Json>[] None = Array.Empty<KeyValuePair<string, Json>>();").line();
    body.line("private readonly ClientRuntime _runtime;").line();
    doc(body, ["The API's servers by name."]);
    body.line(`public static readonly IReadOnlyDictionary<string, string> Servers = new Dictionary<string, string> { ${ir.servers.map((server) => `[${str(server.name)}] = ${str(server.url)}`).join(", ")} };`).line();
    doc(body, ["Used when Options.Server is null."]);
    body.line(`public const string DefaultServer = ${str(ir.defaultServer)};`).line();
    doc(body, ["Limits a call when Options.TimeoutMs is null."]);
    body.line("public const long DefaultTimeoutMs = 60000;").line();
    doc(body, ["Builds a client; throws SdkException for an unknown server."]);
    body.line("public Client(Options? options = null)").line("{").indent((fn) => {
      fn.line("var settings = options ?? new Options();");
      fn.line("var server = settings.Server ?? DefaultServer;");
      fn.line('var baseUrl = settings.BaseUrl ?? (Servers.TryGetValue(server, out var url) ? url : throw new SdkException("unknown server " + server));');
      fn.line("var clock = settings.Clock ?? new SystemClock();");
      fn.line("var transport = settings.Transport ?? new HttpClientTransport(settings.ClientCertificates, settings.TrustedRoots);");
      fn.line("var runtime = new ClientRuntime(").indent((args) => {
        args.line("baseUrl,");
        args.line("transport,");
        args.line("clock,");
        args.line(`new MiddlewareEntry[] {${ir.use.length === 0 ? "" : ` ${ir.use.map((name) => configEntry(ir, name)).join(", ")} `}},`);
        args.line(`new Dictionary<string, MiddlewareEntry> {${opLevel.length === 0 ? "" : ` ${opLevel.map((name) => `[${str(name)}] = ${configEntry(ir, name)}`).join(", ")} `}},`);
        args.line("settings.Middleware.ToArray(),");
        args.line("Events.Combine(settings.OnEvent, settings.OnEvents),");
        args.line("settings.TimeoutMs ?? DefaultTimeoutMs,");
        const versions = ir.apiVersions;
        if (versions === undefined) args.line(`new SdkInfo(${str(sdk.name)}, ${str(sdk.version)}, "csharp"), null, settings.AllowedPaginationOrigins, settings.Tracer, settings.Retry, settings.MaxRedirects, settings.Transport == null);`);
        else {
          args.line(`new SdkInfo(${str(sdk.name)}, ${str(sdk.version)}, "csharp"),`);
          args.line(`new ApiVersion(${str(versions.header)}, settings.ApiVersion ?? ${str(versions.values.at(-1) ?? "")}, new[] { ${versions.values.map(str).join(", ")} }), settings.AllowedPaginationOrigins, settings.Tracer, settings.Retry, settings.MaxRedirects, settings.Transport == null);`);
        }
      });
      fn.line("_runtime = runtime;");
      fn.line("Raw = new RawClient(runtime);");
    });
    body.line("}").line();
    doc(body, ["The operations that also return the response and take per-call options."]);
    body.line("public RawClient Raw { get; }").line();
    doc(body, ["Releases the connections of the transport this client made; a transport passed in Options is not disposed."]);
    body.line("public void Dispose() => _runtime.Dispose();").line();
    ir.operations.forEach((operation) => {
      emitMethod(body, ir, operation);
      if (operation.paginate !== undefined) emitIterator(body, ir, operation, operation.paginate);
      if (operation.wait !== undefined) emitWait(body, ir, operation, operation.wait);
    });
    body.line("private static KeyValuePair<string, Json> P(string name, Json value) => new KeyValuePair<string, Json>(name, value);");
  });
  writer.line("}").line();

  doc(writer, ["The same operations, returning the response too and taking per-call options."]);
  writer.line("public partial class RawClient").line("{").indent((body) => {
    body.line("private static readonly KeyValuePair<string, Json>[] None = Array.Empty<KeyValuePair<string, Json>>();");
    body.line("private readonly ClientRuntime _runtime;").line();
    body.line("internal RawClient(ClientRuntime runtime)").line("{").indent((fn) => fn.line("_runtime = runtime;")).line("}").line();
    body.line("internal IClock Clock => _runtime.Clock;").line();
    ir.operations.forEach((operation) => emitSpec(body, operation));
    ir.operations.forEach((operation) => emitRaw(body, ir, operation));
    body.line("private static KeyValuePair<string, Json> P(string name, Json value) => new KeyValuePair<string, Json>(name, value);");
  });
  writer.line("}");
}

export function emitErrors(ir: Ir, header: string, namespace: string): string {
  const declared = [...new Map(ir.operations.flatMap((operation) => operation.errors).map((error) => [error.name, error])).values()].sort((a, b) => (a.name < b.name ? -1 : 1));
  const writer = csharp().line(header).line().line(`using ${namespace}.Runtime;`).line();
  writer.line(`namespace ${namespace}`).line("{").indent((body) => {
    declared.forEach((error, index) => {
      if (index > 0) body.line();
      doc(body, [`The declared ${error.name} error.`]);
      body.line(`public partial class ${exceptionName(error.name)} : ApiException`).line("{").indent((cls) => {
        cls.line(`public ${exceptionName(error.name)}(int status, Json body, HttpResponse response)`).indent((base) => base.line(`: base(${str(error.name)}, status, body, response)`));
        cls.line("{").line("}");
      });
      body.line("}");
    });
  });
  writer.line("}");
  return writer.toString();
}

/** Method names a Client already has. */
const TAKEN = ["Raw", "Servers", "DefaultServer", "DefaultTimeoutMs", "Dispose"];

export function emitClientFile(ir: Ir, header: string, namespace: string, sdk: { readonly name: string; readonly version: string }): string {
  ir.operations.forEach((operation) => {
    if (TAKEN.includes(pascal(operation.name))) throw new Error(`operation ${operation.name} would clash with the client's ${pascal(operation.name)} member; rename the operation`);
  });
  const writer = csharp().line(header).line("#pragma warning disable CS0618 // the client calls its own deprecated operations").line();
  ["System", "System.Collections.Generic", "System.Linq", "System.Runtime.CompilerServices", "System.Threading", "System.Threading.Tasks", `${namespace}.Runtime`].forEach((name) => writer.line(`using ${name};`));
  writer.line().line(`namespace ${namespace}`).line("{").indent((body) => {
    emitOptions(body, ir);
    ir.operations.forEach((operation) => emitParams(body, ir, operation));
    ir.operations.forEach((operation) => emitHeaders(body, ir, operation));
    emitClient(body, ir, sdk);
  });
  writer.line("}");
  return writer.toString().replace(/\n\n(\s*)}\n/g, "\n$1}\n");
}
