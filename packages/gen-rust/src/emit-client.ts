// src/client.rs: Options, Client, one method per operation, RawClient, params structs, specs and error names.

import type { CodeWriter } from "@sdkloom/codegen";
import { bodyCursorModels, bodyCursorPath, pagedItems, paramWireName, retainedPollParams, textResult, type Field, type Ir, type Operation, type Pagination, type TypeNode, type Wait } from "@sdkloom/ir";
import { rustName } from "@sdkloom/transpile";
import { debugField, emitRedactedDebug } from "./emit-models.ts";
import { constant, decoder, doc, fieldDecoder, fieldType, pascal, pathParamName, rust, rustType, snake, str } from "./names.ts";

/** Options every client has besides middleware configuration. */
export const CLIENT_OPTIONS = ["server", "base_url", "transport", "timeout_ms", "allowed_pagination_origins", "middleware", "on_event", "on_events", "tracer", "clock", "proxy", "retry", "max_redirects"];

/** Whether any middleware config field is a credential (text or provider function). */
export function hasCredentials(ir: Ir): boolean {
  return ir.middlewares.some((middleware) => middleware.config.some((item) => item.credential === true));
}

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

/** The type of a stream body argument: any reader, read as the request is sent (moved, so the async client can send it from a thread). */
export const STREAM_ARGUMENT = "impl std::io::Read + Send + 'static";

/** The Rust type an operation returns: () for nothing, Vec<u8> for bytes, a BodyStream read as it arrives for a stream, String for text, else the decoded type; Option of it when it may be absent. */
export function resultType(operation: Operation): string {
  if (operation.events !== undefined) return `EventStream<${rustType(operation.events)}>`;
  const kind = resultKind(operation);
  if (kind === undefined) return "()";
  const type = kind === "text" ? "String" : kind === "stream" ? "BodyStream" : kind !== "json" ? "Vec<u8>" : fieldType({ type: operation.returns as TypeNode, optional: false, nullable: operation.returnsNullable === true });
  return operation.returnsOptional === true ? `Option<${type}>` : type;
}

/** The type of a value the mock takes: the result itself, even when it may be absent (that is returns_nothing()); a stream result is answered with its bytes. */
export function mockResultType(operation: Operation): string {
  const stream = operation.events === undefined && resultKind(operation) === "stream";
  const type = stream ? (operation.returnsOptional === true ? "Option<Vec<u8>>" : "Vec<u8>") : resultType(operation);
  return operation.returnsOptional === true ? type.slice("Option<".length, -1) : type;
}

/** An event stream whose data stays text: no decoder, the data is a String. */
export function textEvents(node: TypeNode): boolean {
  return node.kind === "primitive" && node.name === "string";
}

export function paramsType(operation: Operation): string {
  return `${pascal(operation.name)}Params`;
}

function named(operation: Operation): Operation["params"] {
  return operation.params.filter((param) => param.in !== "path");
}

/** Path parameters by value (&str for strings), the body by reference, then a params struct when there are others. */
function argument(node: TypeNode): string {
  const type = rustType(node);
  return type === "String" ? "&str" : type;
}

/** One argument of an operation's method: its name and declared type (a borrowed type starts with &). */
export interface Argument {
  readonly name: string;
  readonly type: string;
}

export function argumentsOf(operation: Operation): Argument[] {
  const path = operation.params.filter((param) => param.in === "path");
  return [
    ...path.map((param) => ({ name: pathParamName(param.name), type: argument(param.type) })),
    ...(operation.body === undefined ? [] : [{ name: "body", type: kindOf(operation.body) === "json" || kindOf(operation.body) === "multipart" ? `&${rustType(operation.body)}` : kindOf(operation.body) === "stream" ? STREAM_ARGUMENT : "&[u8]" }]),
    ...(named(operation).length === 0 ? [] : [{ name: "params", type: `&${paramsType(operation)}` }]),
  ];
}

export function signature(operation: Operation): { declaration: string; call: string } {
  const all = argumentsOf(operation);
  return { declaration: ["&self", ...all.map((item) => `${item.name}: ${item.type}`)].join(", "), call: all.map((item) => item.name).join(", ") };
}

function skipName(operation: Operation): string {
  return `SKIP_${constant(operation.name)}`;
}

function hasSkip(operation: Operation): boolean {
  return operation.skip !== undefined && operation.skip.length > 0;
}

function specName(operation: Operation): string {
  return `SPEC_${constant(operation.name)}`;
}

function errorFactory(name: string): string {
  return `error_${snake(name)}`;
}

function emitParams(writer: CodeWriter, operation: Operation): void {
  if (named(operation).length === 0) return;
  doc(writer, [`The query and header parameters of ${snake(operation.name)}; start from Default.`]);
  writer.line("#[derive(Clone, Debug, Default, PartialEq)]");
  writer.line(`pub struct ${paramsType(operation)} {`).indent((body) => {
    named(operation).forEach((param) => {
      doc(body, param.doc === undefined ? [] : [param.doc]);
      body.line(`pub ${snake(param.name)}: ${fieldType({ type: param.type, optional: param.optional, nullable: false })},`);
    });
  });
  writer.line("}").line();
}

const KIND: Readonly<Record<"json" | "bytes" | "stream" | "multipart" | "form" | "text", string>> = {
  json: "Kind::Json",
  bytes: "Kind::Bytes",
  stream: "Kind::Stream",
  multipart: "Kind::Multipart",
  form: "Kind::Form",
  text: "Kind::Text",
};

function emitSpec(writer: CodeWriter, operation: Operation): void {
  const body = operation.form === true ? "form" : kindOf(operation.body);
  const result = resultKind(operation);
  const resultSpec = operation.events !== undefined ? "Some(Kind::Events)" : result === undefined ? "None" : `Some(${KIND[result]})`;
  writer.line(`static ${specName(operation)}: OperationSpec = OperationSpec {`).indent((spec) => {
    spec.line(`name: ${str(operation.name)},`);
    spec.line(`method: ${str(operation.method)},`);
    spec.line(`path: ${str(operation.path)},`);
    spec.line(`body: ${body === undefined ? "None" : `Some(${KIND[body]})`},`);
    spec.line(`result: ${resultSpec},`);
    spec.line(`errors: &[${operation.errors.map((error) => `(${error.status}, ${errorFactory(error.name)})`).join(", ")}],`);
    spec.line(`uses: &[${operation.use.map(str).join(", ")}],`);
    spec.line(`since: ${operation.since === undefined ? "None" : `Some(${str(operation.since)})`},`);
    spec.line(`content_type: ${operation.contentType === undefined ? "None" : `Some(${str(operation.contentType)})`},`);
    spec.line(`accept: ${operation.accept === undefined ? "None" : `Some(${str(operation.accept)})`},`);
  });
  writer.line("};").line();
  // Only an operation that skips SDK-wide middleware names it; the others keep the same text as before.
  if (hasSkip(operation)) writer.line(`static ${skipName(operation)}: &[&str] = &[${(operation.skip ?? []).map(str).join(", ")}];`).line();
}

function operationDoc(operation: Operation): string[] {
  return [
    operation.doc ?? snake(operation.name),
    "",
    `HTTP: ${operation.method} ${operation.path}`,
    ...(operation.since === undefined ? [] : [`Since API version ${operation.since}.`]),
    ...(operation.events === undefined ? [] : ["", `Server-sent events, read as they arrive: \`for event in client.${snake(operation.name)}(…)? { let event = event?; … }\`. Drop the stream to stop early.`]),
    ...(operation.stability === "stable" ? [] : [`Stability: ${operation.stability}`]),
    ...operation.errors.map((error) => `Fails with errors::${constant(error.name)} for HTTP ${error.status}.`),
    "Fails with an ApiError for any other non-2xx response.",
  ];
}

function args(operation: Operation): string[] {
  const path = operation.params.filter((param) => param.in === "path");
  const query = operation.params.filter((param) => param.in === "query");
  const headers = operation.params.filter((param) => param.in === "header");
  const value = (param: Operation["params"][number]): string => `params.${snake(param.name)}.to_json()`;
  const kind = kindOf(operation.body);
  const parts = (operation.multipart ?? []).map((part) => `PartSpec { name: ${str(part.name)}, file: ${part.file}, optional: ${part.optional}, content_type: ${part.contentType === undefined ? "None" : `Some(${str(part.contentType)})`} }`);
  const multipart = parts.length > 0 ? `body.check_parts(&[${parts.join(", ")}])?.to_body()` : "body.to_body()";
  const json = operation.form === true ? "encode_form(&body.to_json())?" : "body.to_json().to_json_string().into_bytes()";
  const body = kind === undefined || kind === "stream" ? "None" : kind === "json" ? `Some(${json})` : kind === "multipart" ? `Some(${multipart})` : "Some(body.to_vec())";
  return [
    "Args {",
    `    path: vec![${path.map((param) => `(${str(paramWireName(param))}, ${pathParamName(param.name)}.to_json())`).join(", ")}],`,
    `    query: vec![${query.map((param) => `(${str(paramWireName(param))}, ${value(param)})`).join(", ")}],`,
    `    headers: vec![${headers.map((param) => `(${str(paramWireName(param))}, ${value(param)})`).join(", ")}],`,
    `    body: ${body},`,
    `    stream: ${kind === "stream" ? "Some(StreamBody::new(body))" : "None"},`,
    "}",
  ];
}

function emitRaw(writer: CodeWriter, ir: Ir, operation: Operation): void {
  const type = resultType(operation);
  const { declaration } = signature(operation);
  doc(writer, [`${snake(operation.name)} with the response, so the HTTP status and headers are available; options change this call.`]);
  writer.line(`pub fn ${snake(operation.name)}(${declaration.replace("&self", "&self, options: &CallOptions")}) -> Result<RawResult<${type}>, Error> {`).indent((fn) => {
    const lines = args(operation);
    fn.line(`let args = ${lines[0]}`);
    lines.slice(1, -1).forEach((line) => fn.line(line));
    fn.line("};");
    fn.line(hasSkip(operation) ? `let response = call_skipping(&self.runtime, &${specName(operation)}, ${skipName(operation)}, args, options)?;` : `let response = call(&self.runtime, &${specName(operation)}, args, options)?;`);
    const kind = resultKind(operation);
    const optional = operation.returnsOptional === true;
    const wrap = (value: string): string => (optional ? `Some(${value})` : value);
    if (operation.events !== undefined) {
      const stream = textEvents(operation.events) ? "EventStream::text(&response)" : `EventStream::json(&response, ${decoder(ir, operation.events, `operations.${operation.name}.events`)})`;
      fn.line(`Ok(RawResult { data: ${stream}, response })`);
      return;
    }
    if (kind === undefined) {
      fn.line("Ok(RawResult { data: (), response })");
      return;
    }
    // A 204 or an empty body: no result when it is optional, the empty text for a text result, a decode error otherwise.
    if (optional) fn.line("if no_content(&response) {").indent((branch) => branch.line("return Ok(RawResult { data: None, response });")).line("}");
    else if (kind === "text") fn.line("if no_content(&response) {").indent((branch) => branch.line("return Ok(RawResult { data: String::new(), response });")).line("}");
    else if (kind === "json" && operation.returnsNullable !== true) fn.line("if no_content(&response) {").indent((branch) => branch.line("return Err(no_body_error(&response));")).line("}");
    if (kind === "text") fn.line(`let data = ${wrap("response.text()")};`).line("Ok(RawResult { data, response })");
    else if (kind === "stream") fn.line(`let data = ${wrap("response.body_reader()")};`).line("Ok(RawResult { data, response })");
    else if (kind !== "json") fn.line(`let data = ${wrap("response.body.clone()")};`).line("Ok(RawResult { data, response })");
    else {
      fn.line("let value = response.json()?;");
      fn.line(`let data = (${fieldDecoder(ir, { type: operation.returns as TypeNode, nullable: operation.returnsNullable === true }, `operations.${operation.name}.returns`)})(&value, "$")?;`);
      fn.line(`Ok(RawResult { data: ${wrap("data")}, response })`);
    }
  });
  writer.line("}").line();
}

const HEADER_PARSER: Readonly<Record<string, string>> = { int: "parse_integer", int64: "parse_integer", number: "parse_number", bool: "parse_bool", decimal: "parse_decimal" };

/** <Name>Headers and read_<name>_headers: the response headers an operation declares, typed, read from any response of the operation. */
function emitHeaders(writer: CodeWriter, operation: Operation): void {
  const headers = operation.responseHeaders;
  if (headers === undefined) return;
  const name = `${pascal(operation.name)}Headers`;
  doc(writer, [`The response headers of ${snake(operation.name)}, converted to their types.`]);
  writer.line("#[derive(Clone, Debug, PartialEq)]").line(`pub struct ${name} {`).indent((body) =>
    headers.forEach((header) => {
      doc(body, header.doc === undefined ? [] : [header.doc]);
      body.line(`pub ${snake(header.name)}: ${fieldType({ type: header.type, optional: header.optional, nullable: false })},`);
    }),
  );
  writer.line("}").line();
  doc(writer, [`Reads them from a response of ${snake(operation.name)}, e.g. the response of its raw result.`, "A required header the response lacks is an Error::Decode."]);
  writer.line(`pub fn read_${snake(operation.name)}_headers(response: &Response) -> Result<${name}, Error> {`).indent((fn) => {
    fn.line(`Ok(${name} {`).indent((fields) =>
      headers.forEach((header) => {
        const parser = `headers::${header.type.kind === "primitive" ? (HEADER_PARSER[header.type.name] ?? "parse_text") : "parse_text"}`;
        fields.line(`${snake(header.name)}: headers::${header.optional ? "read_header" : "require_header"}(response, ${str(header.wire ?? header.name)}, ${parser})?,`);
      }),
    );
    fn.line("})");
  });
  writer.line("}").line();
}

function emitMethod(writer: CodeWriter, operation: Operation): void {
  const { declaration, call } = signature(operation);
  doc(writer, operationDoc(operation));
  if (operation.deprecated !== undefined) writer.line(`#[deprecated(note = ${str(operation.deprecated)})]`);
  writer.line(`pub fn ${snake(operation.name)}(${declaration}) -> Result<${resultType(operation)}, Error> {`).indent((fn) => {
    fn.line(`self.raw().${snake(operation.name)}(${["&CallOptions::default()", ...(call === "" ? [] : [call])].join(", ")}).map(|result| result.data)`);
  });
  writer.line("}").line();
}

/** <name>_with: the same call with per-call options (timeout, headers, retry policy, idempotency key). */
function emitMethodWith(writer: CodeWriter, operation: Operation): void {
  const { declaration, call } = signature(operation);
  doc(writer, [`${snake(operation.name)} with per-call options: a timeout, extra headers, a retry policy that replaces the client's, an idempotency key.`, "", `See \`${snake(operation.name)}\`.`]);
  if (operation.deprecated !== undefined) writer.line(`#[deprecated(note = ${str(operation.deprecated)})]`);
  writer.line(`pub fn ${snake(operation.name)}_with(${declaration}, options: &CallOptions) -> Result<${resultType(operation)}, Error> {`).indent((fn) => {
    fn.line(`self.raw().${snake(operation.name)}(${["options", ...(call === "" ? [] : [call])].join(", ")}).map(|result| result.data)`);
  });
  writer.line("}").line();
}

/** <name>_all: a Pager over every item of every page, fetched as the caller iterates (kit block pagination.iterate). */
/** <name>_and_wait: starts the work, then polls until it is done (kit block lro.wait). */
function emitWait(writer: CodeWriter, ir: Ir, operation: Operation, wait: Wait): void {
  const name = snake(operation.name);
  const type = resultType(operation);
  const poll = ir.operations.find((candidate) => candidate.name === wait.poll);
  if (poll === undefined) throw new Error(`operations.${operation.name}.wait: no operation ${wait.poll}`);
  const { declaration, call } = signature(operation);
  const retained = retainedPollParams(operation, poll, wait);
  const taken = retained.find((param) => param.in === "path" && ["self", "first", "done", "current", "params"].includes(pathParamName(param.name)));
  if (taken !== undefined) throw new Error(`operations.${operation.name}.wait: parameter ${taken.name} would shadow a variable of ${name}_and_wait; rename it`);
  // The poll operation's path parameters in its own order (the id from the result, the rest from this call's arguments), then its query and header parameters.
  const pollPath = poll.params.filter((param) => param.in === "path").map((param) => {
    if (param.name !== wait.param) return pathParamName(param.name);
    return param.type.kind === "primitive" && param.type.name === "int" ? `current.${snake(wait.from)}` : `&current.${snake(wait.from)}`;
  });
  const pollNamed = retained.filter((param) => param.in !== "path").map((param) => `${snake(param.name)}: params.${snake(param.name)}.clone()`);
  const pollParams = poll.params.some((param) => param.in !== "path") ? [`&${paramsType(poll)}${pollNamed.length === 0 ? "::default()" : ` { ${pollNamed.join(", ")}, ..${paramsType(poll)}::default() }`}`] : [];
  const pollArgs = [...pollPath, ...pollParams];
  doc(writer, [
    `${name}, then ${snake(wait.poll)} every ${wait.intervalMs} ms until ${snake(wait.field)} is ${wait.done.join(" or ")}; the finished result.`,
    "",
    `Fails with Error::WaitTimeout when the work is not done within ${wait.timeoutMs} ms.`,
  ]);
  writer.line(`pub fn ${name}_and_wait(${declaration}) -> Result<${type}, Error> {`).indent((fn) => {
    fn.line(`let first = self.${name}(${call})?;`);
    fn.line(`let done = [${wait.done.map(str).join(", ")}];`);
    fn.line(`wait_until(first, |current| self.${snake(wait.poll)}(${pollArgs.join(", ")}), |current| done.contains(&current.${snake(wait.field)}.as_str()), self.runtime.clock.as_ref(), ${wait.intervalMs}, ${wait.timeoutMs})`);
  });
  writer.line("}").line();
}

/** The request body with the cursor set: each model on the path to it is rebuilt by struct update syntax, the rest is cloned. */
function withCursorModel(models: readonly string[], path: readonly string[]): string {
  const nest = (prefix: string, index: number): string => {
    const field = snake(path[index] as string);
    const value = index === path.length - 1 ? "Some(cursor)" : nest(`${prefix}.${field}`, index + 1);
    return `${rustType({ kind: "ref", name: models[index] as string })} { ${field}: ${value}, ..${prefix}.clone() }`;
  };
  return nest("current", 0);
}

function emitIterator(writer: CodeWriter, ir: Ir, operation: Operation, paginate: Pagination): void {
  const returns = operation.returns;
  const page = returns?.kind === "ref" ? ir.types.find((named) => named.name === returns.name) : undefined;
  const fields = page?.type.kind === "object" ? page.type.fields : [];
  const { item, field: itemsField } = pagedItems(ir, operation);
  const name = snake(operation.name);
  const params = paramsType(operation);
  const { declaration, call } = signature(operation);
  // Every borrowed argument lives as long as the pager: it calls the operation again for each page.
  const borrowed = declaration.replaceAll("&self", "&'a self").replace(/: &(?!')/g, ": &'a ");
  const items = `page.${snake(itemsField ?? "")}`;
  doc(writer, [`Every item of every ${name} page, fetched as you iterate: \`for item in client.${name}_all(…) { let item = item?; … }\`.`]);
  if (operation.deprecated !== undefined) writer.line(`#[deprecated(note = ${str(operation.deprecated)})]`);
  if (paginate.kind === "link") {
    // The Link header names the next page: the same operation is called at that URL.
    writer.line(`pub fn ${name}_all<'a>(${borrowed}) -> Pager<'a, ${rustType(item)}> {`).indent((fn) => {
      const args = ["&options", ...(call === "" ? [] : [call])].join(", ");
      fn.line("Pager::new(None, move |url: &Option<String>| {").indent((inner) => {
        inner.line("let target = match url {").indent((arms) => {
          arms.line("Some(target) => Some(resolve_page_url(&self.runtime.base_url, target, &self.runtime.allowed_pagination_origins)?),");
          arms.line("None => None,");
        }).line("};");
        inner.line("let options = CallOptions { url: target, ..CallOptions::default() };");
        inner.line(`self.raw().${name}(${args})`);
      });
      fn.line(`}, |_url: &Option<String>, page: RawResult<${resultType(operation)}>| {`).indent((inner) => {
        inner.line('let next = next_link(page.response.header("link").as_deref());');
        inner.line(`(page.data${itemsField === undefined ? "" : `.${snake(itemsField)}`}, next.map(Some))`);
      });
      fn.line("})");
    });
    writer.line("}").line();
    return;
  }
  // A cursor in the body walks the request body; any other pagination walks the query and header parameters.
  const bodyPath = paginate.kind === "cursor" ? bodyCursorPath(paginate) : undefined;
  const state = bodyPath !== undefined && operation.body !== undefined ? { type: rustType(operation.body), first: "body.clone()", fetch: call.replace(/\bbody\b/, "current") } : { type: params, first: "params.clone()", fetch: call.replace(/\bparams\b/, "current") };
  writer.line(`pub fn ${name}_all<'a>(${borrowed}) -> Pager<'a, ${rustType(item)}> {`).indent((fn) => {
    fn.line(`Pager::new(${state.first}, move |current: &${state.type}| self.${name}(${state.fetch}), |current: &${state.type}, page: ${resultType(operation)}| {`).indent((step) => {
      const param = snake(paginate.param);
      if (paginate.kind === "after") {
        step.line(`let next = match ${items}.last() {`).indent((arms) => {
          arms.line(`Some(last) if page.${snake(paginate.more)} => Some(${params} { ${param}: Some(last.${snake(paginate.id)}.clone()), ..current.clone() }),`);
          arms.line("_ => None,");
        });
        step.line("};");
      } else if (paginate.kind === "cursor") {
        const next = fields.find((entry) => entry.name === paginate.next);
        if (next === undefined) throw new Error(`operations.${operation.name}.paginate: no field ${paginate.next}`);
        const read = `page.${snake(paginate.next)}`;
        const cursor = next.optional && next.nullable ? `${read}.clone().flatten()` : next.optional || next.nullable ? `${read}.clone()` : `Some(${read}.clone())`;
        step.line(`let next = match ${cursor} {`).indent((arms) => {
          arms.line(`Some(cursor) if !cursor.is_empty() => Some(${bodyPath === undefined ? `${params} { ${param}: Some(cursor), ..current.clone() }` : withCursorModel(bodyCursorModels(ir, operation, bodyPath), bodyPath)}),`);
          arms.line("_ => None,");
        });
        step.line("};");
      } else {
        step.line(`let count = ${items}.len() as i64;`);
        const short = paginate.limit === undefined ? "" : ` || current.${snake(paginate.limit)}.map(|limit| count < limit).unwrap_or(false)`;
        step.line(`let next = if count == 0${short} { None } else { Some(${params} { ${param}: Some(current.${param}.unwrap_or(0) + count), ..current.clone() }) };`);
      }
      step.line(`(${items}, next)`);
    });
    fn.line("})");
  });
  writer.line("}").line();
}

function configEntry(ir: Ir, name: string): string {
  const middleware = ir.middlewares.find((candidate) => candidate.name === name);
  if (middleware === undefined) throw new Error(`unknown middleware ${name}`);
  const credentials = middleware.config.filter((item) => item.credential === true);
  if (credentials.length > 0) {
    // Credential fields are resolved before each request; the others are bound once.
    const plain = middleware.config.filter((item) => item.credential !== true).map((item) => `(${str(item.name)}.to_string(), options.${snake(item.name)}.to_json())`);
    const bound = credentials.map((item) => `(${str(item.name)}.to_string(), ${item.optional ? `options.${snake(item.name)}.clone()` : `Some(options.${snake(item.name)}.clone())`})`);
    return `entry_with_credentials(${str(name)}, middleware::${rustName(name)}, vec![${plain.join(", ")}], vec![${bound.join(", ")}])`;
  }
  const config = middleware.config.map((item) => `(${str(item.name)}.to_string(), options.${snake(item.name)}.to_json())`);
  return `entry(${str(name)}, middleware::${rustName(name)}, vec![${config.join(", ")}])`;
}

function emitClient(writer: CodeWriter, ir: Ir, sdk: { readonly name: string; readonly version: string }): void {
  doc(writer, ["How a Client is configured; start from Options::default() and set what you need."]);
  writer.line("#[derive(Clone, Default)]").line("pub struct Options {").indent((body) => {
    configFields(ir).forEach((item) => {
      doc(body, item.doc === undefined ? [] : [item.doc]);
      body.line(`pub ${snake(item.name)}: ${fieldType({ type: item.type, optional: item.optional, nullable: false, credential: item.credential })},`);
    });
    doc(body, ["A key of SERVERS; DEFAULT_SERVER when None."]);
    body.line("pub server: Option<String>,");
    doc(body, ["Replaces the server's URL, e.g. for a proxy or a test server."]);
    body.line("pub base_url: Option<String>,");
    doc(body, ["Sends requests; HTTP/1.1 over std::net when None (http only: https needs a TLS transport, see `sdkloom adapter rust`)."]);
    body.line("pub transport: Option<Arc<dyn Transport>>,");
    doc(body, ["Limits each call; DEFAULT_TIMEOUT_MS when None."]);
    body.line("pub timeout_ms: Option<i64>,");
    doc(body, ["Extra origins (scheme://host[:port]) a Link pagination URL may leave base_url for; same-origin is always allowed."]);
    body.line("pub allowed_pagination_origins: Vec<String>,");
    doc(body, ["Runs after the SDK's own middleware, in order."]);
    body.line("pub middleware: Vec<MiddlewareEntry>,");
    doc(body, ["Receives the request lifecycle events (request.start, request.retry, request.end, request.error) and every event middleware emits."]);
    body.line("pub on_event: Option<EventListener>,");
    doc(body, ["More listeners; they run after on_event, in order."]);
    body.line("pub on_events: Vec<EventListener>,");
    doc(body, ["Starts a span per call and sends its traceparent header, e.g. an adapter over OpenTelemetry; None for none."]);
    body.line("pub tracer: Option<Arc<dyn Tracer>>,");
    doc(body, ["Measures time and waits; the system clock when None."]);
    body.line("pub clock: Option<Arc<dyn Clock>>,");
    doc(body, ["\"http://host:port\" of an HTTP proxy (default transport only)."]);
    body.line("pub proxy: Option<String>,");
    doc(body, ["Repeats retryable failures (a 408, 429 or 5xx response, a network or timeout error); no retries when None. A call's `CallOptions::retry` replaces it."]);
    body.line("pub retry: Option<RetryPolicy>,");
    doc(body, ["Redirects followed per attempt (301, 302, 303, 307, 308); 5 when None, 0 follows none."]);
    body.line("pub max_redirects: Option<u32>,");
    const versions = ir.apiVersions;
    if (versions !== undefined) {
      if (configFields(ir).some((item) => snake(item.name) === "api_version")) throw new Error("a middleware config field apiVersion collides with the api_version client option of apiVersions");
      doc(body, [`The API version to use, sent as ${versions.header}: ${versions.values.join(", ")}. Defaults to ${versions.values.at(-1) ?? ""}, the newest.`]);
      body.line("pub api_version: Option<String>,");
    }
  });
  writer.line("}").line();
  // Options holds the middleware configuration, API keys among it; its Debug shows secrets as [REDACTED].
  emitRedactedDebug(writer, "Options", [
    ...configFields(ir).map((item) => debugField({ name: item.name, type: item.type, optional: item.optional, nullable: false }, "self")),
    'f.field("server", &self.server);',
    'f.field("base_url", &self.base_url);',
    'f.field("timeout_ms", &self.timeout_ms);',
    'f.field("proxy", &self.proxy);',
    'f.field("retry", &self.retry);',
    'f.field("max_redirects", &self.max_redirects);',
    ...(ir.apiVersions === undefined ? [] : ['f.field("api_version", &self.api_version);']),
  ]);

  const opLevel = [...new Set(ir.operations.flatMap((operation) => operation.use))].sort();
  doc(writer, [ir.doc ?? ir.name, "", "Thread-safe: build one and share it (it is cheap to clone)."]);
  writer.line("#[derive(Clone)]").line("pub struct Client {").indent((body) => body.line("runtime: Runtime,")).line("}").line();
  doc(writer, ["The same operations, returning the response too and taking per-call options."]);
  writer.line("pub struct RawClient<'a> {").indent((body) => body.line("runtime: &'a Runtime,")).line("}").line();

  writer.line("#[allow(deprecated)]").line("impl Client {").indent((body) => {
    doc(body, ["Builds a client; fails for an unknown server."]);
    body.line("pub fn new(options: Options) -> Result<Client, Error> {").indent((fn) => {
      fn.line("let server = options.server.clone().unwrap_or_else(|| DEFAULT_SERVER.to_string());");
      fn.line("let base_url = match &options.base_url {").indent((arms) => {
        arms.line("Some(url) => url.clone(),");
        arms.line(`None => SERVERS.iter().find(|(name, _)| *name == server).map(|(_, url)| url.to_string()).ok_or_else(|| Error::thrown(format!("unknown server {}", server)))?,`);
      });
      fn.line("};");
      fn.line("let transport: Arc<dyn Transport> = match &options.transport {").indent((arms) => {
        arms.line("Some(transport) => transport.clone(),");
        arms.line("None => Arc::new(StdTransport::with_proxy(options.proxy.clone())),");
      });
      fn.line("};");
      fn.line("let clock: Arc<dyn Clock> = options.clock.clone().unwrap_or_else(|| Arc::new(SystemClock::new()));");
      fn.line("let runtime = Runtime {").indent((fields) => {
        fields.line("base_url,");
        fields.line("transport,");
        fields.line("clock: clock.clone(),");
        fields.line("state: Arc::new(State::new(clock)),");
        fields.line(`middleware: vec![${ir.use.map((name) => configEntry(ir, name)).join(", ")}],`);
        fields.line(`registry: HashMap::from([${opLevel.map((name) => `(${str(name)}.to_string(), ${configEntry(ir, name)})`).join(", ")}]),`);
        fields.line("user_middleware: options.middleware.clone(),");
        fields.line("listeners: options.on_event.clone().into_iter().chain(options.on_events.iter().cloned()).collect(),");
        fields.line("tracer: options.tracer.clone(),");
        fields.line("timeout_ms: Some(options.timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS)),");
        fields.line("retry: options.retry.clone().unwrap_or_default(),");
        fields.line("max_redirects: options.max_redirects.unwrap_or(DEFAULT_MAX_REDIRECTS),");
        fields.line("allowed_pagination_origins: options.allowed_pagination_origins.clone(),");
        fields.line(`sdk: SdkInfo { name: ${str(sdk.name)}.to_string(), version: ${str(sdk.version)}.to_string(), language: "rust".to_string() },`);
        const versions = ir.apiVersions;
        fields.line(
          versions === undefined
            ? "api_version: None,"
            : `api_version: Some(ApiVersion { header: ${str(versions.header)}.to_string(), value: options.api_version.clone().unwrap_or_else(|| ${str(versions.values.at(-1) ?? "")}.to_string()), values: vec![${versions.values.map((value) => `${str(value)}.to_string()`).join(", ")}] }),`,
        );
      });
      fn.line("};");
      fn.line("Ok(Client { runtime })");
    });
    body.line("}").line();
    doc(body, ["The operations that also return the response."]);
    body.line("pub fn raw(&self) -> RawClient<'_> {").indent((fn) => fn.line("RawClient { runtime: &self.runtime }")).line("}").line();
    ir.operations.forEach((operation) => {
      emitMethod(body, operation);
      emitMethodWith(body, operation);
      if (operation.paginate !== undefined) emitIterator(body, ir, operation, operation.paginate);
      if (operation.wait !== undefined) emitWait(body, ir, operation, operation.wait);
    });
  });
  writer.line("}").line();

  writer.line("#[allow(deprecated)]").line("impl<'a> RawClient<'a> {").indent((body) => ir.operations.forEach((operation) => emitRaw(body, ir, operation)));
  writer.line("}").line();
}

/** Method names a Client already has. */
const TAKEN = ["new", "raw", "clone"];

/** The names a Client method of an operation takes: the operation, its call-options variant, its pager and its waiting variant. */
function methodNames(operation: Operation): string[] {
  const name = snake(operation.name);
  return [name, `${name}_with`, ...(operation.paginate === undefined ? [] : [`${name}_all`]), ...(operation.wait === undefined ? [] : [`${name}_and_wait`])];
}

export function emitClientFile(ir: Ir, header: string, sdk: { readonly name: string; readonly version: string }): string {
  ir.operations.forEach((operation) => {
    if (TAKEN.includes(snake(operation.name))) throw new Error(`operation ${operation.name} would clash with the client's ${snake(operation.name)} method; rename the operation`);
  });
  const owners = new Map<string, string>();
  ir.operations.forEach((operation) =>
    methodNames(operation).forEach((method) => {
      const other = owners.get(method);
      if (other !== undefined && other !== operation.name) throw new Error(`operations ${other} and ${operation.name} would both make a client method ${method}; rename one`);
      owners.set(method, operation.name);
    }),
  );
  const writer = rust().line(header).line("#![allow(unused_imports)]").line();
  writer.line("use crate::middleware;");
  writer.line("use crate::models::*;");
  writer.line("use crate::runtime::models::*;");
  writer.line("use crate::runtime::{call, entry, ApiVersion, Args, BodyStream, CallOptions, Clock, Decimal, Error, EventListener, EventStream, Json, Kind, MiddlewareEntry, MultipartForm, OperationSpec, Pager, PartSpec, RawResult, Redacted, Response, RetryPolicy, Runtime, SdkInfo, State, StdTransport, StreamBody, SystemClock, ToJson, Tracer, Transport};");
  if (hasCredentials(ir)) writer.line("use crate::runtime::{entry_with_credentials, Credential};");
  if (ir.operations.some(hasSkip)) writer.line("use crate::runtime::call_skipping;");
  writer.line("use crate::runtime::client::{no_body_error, no_content};");
  writer.line("use crate::runtime::redirect::DEFAULT_MAX_REDIRECTS;");
  writer.line("use crate::runtime::form::encode_form;");
  writer.line("use crate::runtime::headers;");
  writer.line("use crate::runtime::pagination::{next_link, resolve_page_url};");
  writer.line("use crate::runtime::wait::wait_until;");
  writer.line("use std::collections::{BTreeMap, HashMap};").line("use std::sync::Arc;").line();

  doc(writer, ["The API's servers by name."]);
  writer.line(`pub const SERVERS: &[(&str, &str)] = &[${ir.servers.map((server) => `(${str(server.name)}, ${str(server.url)})`).join(", ")}];`).line();
  doc(writer, ["Used when Options::server is None."]);
  writer.line(`pub const DEFAULT_SERVER: &str = ${str(ir.defaultServer)};`).line();
  doc(writer, ["Limits a call when Options::timeout_ms is None."]);
  writer.line("pub const DEFAULT_TIMEOUT_MS: i64 = 60000;").line();

  const declared = [...new Set(ir.operations.flatMap((operation) => operation.errors.map((error) => error.name)))].sort();
  doc(writer, ["Names of the declared errors, for Error::is, e.g. `error.is(errors::NOT_FOUND)`."]);
  writer.line("pub mod errors {").indent((body) => declared.forEach((name) => body.line(`pub const ${constant(name)}: &str = ${str(name)};`))).line("}").line();
  declared.forEach((name) =>
    writer.line(`fn ${errorFactory(name)}(status: u16, body: Json, response: Response) -> Error {`).indent((fn) => fn.line(`Error::api_error(${str(name)}, status, body, response)`)).line("}").line(),
  );
  ir.operations.forEach((operation) => emitParams(writer, operation));
  ir.operations.forEach((operation) => emitSpec(writer, operation));
  ir.operations.forEach((operation) => emitHeaders(writer, operation));
  emitClient(writer, ir, sdk);
  return writer.toString();
}
