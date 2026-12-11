// README.md of the generated crate: installation, configuration, operations, pagination and error handling. Every
// ```rust block is a complete program that compiles against the generated crate (see readmeExamples).

import { markdownTable, splitLines, type CodeWriter } from "@sdkloom/codegen";
import { pagedItems, readmePlan, type ExampleCall, type ExampleLiteral, type Ir, type Operation, type ReadmePlan } from "@sdkloom/ir";
import { configFields, paramsType, resultKind, resultType, signature } from "./emit-client.ts";
import { libraryName, type RustInput } from "./generate.ts";
import { constant, fieldType, rust, rustType, snake, str } from "./names.ts";

/** The language tag of the README blocks that are complete programs. */
export const README_LANGUAGE = "rust";

function literal(value: ExampleLiteral): string {
  if (value.type === "string") return str(String(value.value));
  return String(value.value);
}

/** A literal as a field value: strings are owned. */
function fieldValue(value: ExampleLiteral): string {
  return value.type === "string" ? `${literal(value)}.to_string()` : literal(value);
}

/** The arguments of a method call: path parameters, then a params struct when there are query or header parameters. */
function callArgs(call: ExampleCall): string {
  const path = call.args.filter((arg) => arg.in === "path").map((arg) => literal(arg.literal));
  if (!call.operation.params.some((param) => param.in !== "path")) return path.join(", ");
  const fields = call.args.filter((arg) => arg.in !== "path").map((arg) => `${snake(arg.name)}: ${fieldValue(arg.literal)}`);
  const type = paramsType(call.operation);
  return [...path, fields.length === 0 ? `&${type}::default()` : `&${type} { ${[...fields, `..${type}::default()`].join(", ")} }`].join(", ");
}

function hasResult(operation: Operation): boolean {
  return resultKind(operation) !== undefined;
}

function paramsNames(operation: Operation): string[] {
  return operation.params.some((param) => param.in !== "path") ? [paramsType(operation)] : [];
}

function newClient(plan: ReadmePlan): string[] {
  if (plan.config.length === 0) return ["    let client = Client::new(Options::default())?;"];
  return [
    "    let client = Client::new(Options {",
    ...plan.config.map((entry) => `        ${snake(entry.field.name)}: ${entry.env === undefined ? (entry.field.credential === true ? `Credential::from(${literal(entry.literal as ExampleLiteral)})` : fieldValue(entry.literal as ExampleLiteral)) : entry.field.credential === true ? `std::env::var(${str(entry.env)}).unwrap_or_default().into()` : `std::env::var(${str(entry.env)}).unwrap_or_default()`},`),
    "        ..Options::default()",
    "    })?;",
  ];
}

/** A complete program: the use line, then main with a client and the body. */
function program(crate: string, plan: ReadmePlan, names: readonly string[], body: readonly string[]): string[] {
  const imported = [...new Set(["Client", "Options", ...(plan.config.some((entry) => entry.field.credential === true) ? ["Credential"] : []), ...names])].sort();
  return [`use ${crate}::{${imported.join(", ")}};`, "", "fn main() -> Result<(), Box<dyn std::error::Error>> {", ...newClient(plan), ...(body.length === 0 ? [] : [""]), ...body, "    Ok(())", "}"];
}

function code(writer: CodeWriter, lines: readonly string[]): void {
  writer.line("```rust");
  lines.forEach((line) => writer.line(line));
  writer.line("```").line();
}

function builtInOptions(ir: Ir): string[][] {
  const rows = [
    ["server", "`Option<String>`", `A key of \`SERVERS\`: ${ir.servers.map((server) => `\`${server.name}\``).join(", ")}. Defaults to \`${ir.defaultServer}\`.`],
    ["base_url", "`Option<String>`", "Replaces the server URL, e.g. for a proxy or a test server."],
    ["transport", "`Option<Arc<dyn Transport>>`", "Sends requests. Defaults to plain HTTP over `std::net`; give a TLS transport for https (`sdkloom adapter rust ureq`)."],
    ["timeout_ms", "`Option<i64>`", "Per-call timeout in milliseconds. Defaults to 60000."],
    ["allowed_pagination_origins", "`Vec<String>`", "Extra origins a `Link` pagination URL may point to."],
    ["middleware", "`Vec<MiddlewareEntry>`", "Your own middleware, run after the SDK's."],
    ["on_event", "`Option<EventListener>`", "Receives `request.start`, `request.retry`, `request.end`, `request.error` and events emitted by middleware."],
    ["on_events", "`Vec<EventListener>`", "More listeners; they run after `on_event`."],
    ["tracer", "`Option<Arc<dyn Tracer>>`", "Starts a span per call and sends its `traceparent` header (OpenTelemetry adapter)."],
    ["clock", "`Option<Arc<dyn Clock>>`", "Time source, replaced in tests."],
    ["proxy", "`Option<String>`", "`http://host:port` of an HTTP proxy (default transport only)."],
    ["retry", "`Option<RetryPolicy>`", "Repeats a 408, 429 or 5xx response and a network or timeout error with backoff and `Retry-After`. Off by default; a POST or PATCH is repeated only with an idempotency key."],
    ["max_redirects", "`Option<u32>`", "Redirects followed per attempt (301, 302, 303, 307, 308). Defaults to 5; 0 follows none."],
  ];
  const versions = ir.apiVersions;
  if (versions !== undefined) rows.push(["api_version", "`Option<String>`", `API version, sent as \`${versions.header}\`: ${versions.values.map((value) => `\`${value}\``).join(", ")}. Defaults to \`${versions.values.at(-1) ?? ""}\`.`]);
  return rows;
}

function operationRow(operation: Operation): string[] {
  return [
    `\`pub fn ${snake(operation.name)}(${signature(operation).declaration}) -> Result<${resultType(operation)}, Error>\``,
    `\`${operation.method} ${operation.path}\``,
    operation.deprecated === undefined ? (operation.doc ?? "") : `Deprecated: ${operation.deprecated}`,
  ];
}

function emitQuickStart(writer: CodeWriter, crate: string, plan: ReadmePlan): void {
  writer.line("## Quick start").line();
  if (!plan.ready) {
    writer.line("Create a client with `Client::new(Options { .. })` and the options listed under [Configuration](#configuration), then call the operations listed under [Operations](#operations).").line();
    return;
  }
  const call = plan.call;
  if (call === undefined) {
    code(writer, program(crate, plan, [], ["    let _ = client;"]));
    return;
  }
  const invocation = `client.${snake(call.operation.name)}(${callArgs(call)})`;
  const body = hasResult(call.operation) ? [`    let result = ${invocation}?;`, '    println!("{:?}", result);'] : [`    ${invocation}?;`];
  code(writer, program(crate, plan, paramsNames(call.operation), body));
}

function emitConfiguration(writer: CodeWriter, ir: Ir, plan: ReadmePlan): void {
  writer.line("## Configuration").line();
  const options = configFields(ir).map((field) => [snake(field.name), `\`${fieldType({ type: field.type, optional: field.optional, nullable: false, credential: field.credential })}\``, field.optional ? "no" : "yes", field.credential === true ? `${field.doc ?? ""} Text, or \`Credential::provider(|| Ok(token))\`, called before every request.`.trim() : (field.doc ?? "")]);
  const builtIn = builtInOptions(ir).map((row) => [row[0] ?? "", row[1] ?? "", "no", row[2] ?? ""]);
  writer.line("`Client::new(Options { .. })` takes these options; start from `Options::default()` and set what you need:").line();
  markdownTable(["Option", "Type", "Required", "Description"], [...options, ...builtIn]).forEach((line) => writer.line(line));
  writer.line().line("### Authentication").line();
  if (plan.options.length === 0) {
    writer.line("The API definition declares no credentials. Add headers or other request changes with your own `middleware`.").line();
    return;
  }
  const required = plan.options.some((field) => !field.optional);
  writer.line(`Credentials are client options, set when the client is created. ${required ? "Read them from the environment instead of writing them in source code; the examples use:" : "None is required."}`).line();
  plan.config.filter((entry) => entry.env !== undefined).forEach((entry) => writer.line(`- \`${snake(entry.field.name)}\`: the \`${entry.env}\` environment variable`));
  writer.line();
}

function emitPagination(writer: CodeWriter, ir: Ir, crate: string, plan: ReadmePlan): void {
  const paginated = ir.operations.filter((operation) => operation.paginate !== undefined);
  if (paginated.length === 0) return;
  writer.line("## Pagination").line();
  writer.line("A paginated operation returns one page. Each also has an `_all` variant that returns a `Pager`, an iterator that fetches the next page as you go:").line();
  const rows = paginated.map((operation) => [
    `\`pub fn ${snake(operation.name)}_all<'a>(${signature(operation).declaration.replaceAll("&self", "&'a self").replace(/: &(?!')/g, ": &'a ")}) -> Pager<'a, ${rustType(pagedItems(ir, operation).item)}>\``,
    `\`${operation.paginate?.kind ?? ""}\``,
  ]);
  markdownTable(["Method", "Pages by"], rows).forEach((line) => writer.line(line));
  writer.line();
  if (plan.paged === undefined || !plan.ready) return;
  const body = [`    for item in client.${snake(plan.paged.operation.name)}_all(${callArgs(plan.paged)}) {`, "        let item = item?;", '        println!("{:?}", item);', "    }"];
  code(writer, program(crate, plan, paramsNames(plan.paged.operation), body));
}

function emitErrors(writer: CodeWriter, ir: Ir, crate: string, plan: ReadmePlan): void {
  writer.line("## Error handling").line();
  const declared = [...new Set(ir.operations.flatMap((operation) => operation.errors.map((error) => error.name)))].sort();
  writer.line("Every call returns `Result<_, Error>`. `Error::Api` carries the `ApiError` of a response outside 2xx (`status`, `body`, `request_id`, `retryable()`); `Error::Transport` is a request that got no response.");
  if (declared.length > 0) writer.line(`Declared errors are matched by name with \`error.is(errors::NAME)\`: ${declared.map((name) => `\`errors::${constant(name)}\``).join(", ")}.`);
  writer.line();
  const failing = plan.failing;
  if (failing === undefined || !plan.ready) return;
  const error = failing.error;
  const invocation = `client.${snake(failing.call.operation.name)}(${callArgs(failing.call)})`;
  const names = [...paramsNames(failing.call.operation), "Error", ...(error === undefined ? [] : ["errors"])];
  const body = [
    `    match ${invocation} {`,
    hasResult(failing.call.operation) ? '        Ok(result) => println!("{:?}", result),' : '        Ok(_) => println!("done"),',
    ...(error === undefined ? [] : [`        Err(error) if error.is(errors::${constant(error.name)}) => println!("HTTP ${error.status}: {}", error),`]),
    '        Err(Error::Api(error)) => println!("HTTP {}, request {:?}, retryable: {}", error.status, error.request_id, error.retryable()),',
    '        Err(Error::Transport(error)) => println!("no response: {}", error.reason),',
    "        Err(error) => return Err(error.into()),",
    "    }",
  ];
  code(writer, program(crate, plan, names, body));
}

export function emitReadme(input: RustInput): string {
  const { ir } = input;
  const crate = libraryName(input.crateName);
  const plan = readmePlan(ir);
  const writer = rust().line(`# ${input.crateName}`).line();
  splitLines(ir.doc ?? "").forEach((line) => writer.line(line));
  writer.line().line(`> Generated by sdkloom ${input.sdkloomVersion} from \`${input.source}\`. Do not edit by hand: run \`sdkloom build\`.`).line();
  writer.line("## Installation").line().line("```sh").line(`cargo add ${input.crateName}`).line("```").line();
  writer.line(`Standard library only. Rust ${input.kit.supports}. The default transport speaks plain HTTP only, because the standard library has no TLS: a call to an \`https://\` URL fails until you give \`Options::transport\` a TLS transport. In the SDK author's project, \`sdkloom adapter rust ureq\` (or \`reqwest\`) writes one (\`UreqTransport\`) into \`adapters/\`; it and its HTTP library are dependencies of your application, not of this crate. Any other TLS-capable HTTP library works through an implementation of \`Transport\`.`).line();
  emitQuickStart(writer, crate, plan);
  emitConfiguration(writer, ir, plan);
  writer.line("## Operations").line();
  if (ir.operations.length === 0) writer.line("The API definition has no operations yet.").line();
  else {
    markdownTable(["Method", "HTTP", "Description"], ir.operations.map(operationRow)).forEach((line) => writer.line(line));
    writer.line().line("These are methods of `Client`. `client.raw()` has the same operations taking a `&CallOptions` first and returning a `RawResult`, so the HTTP status and headers are available. Each operation also has a `<name>_with` variant that takes a `&CallOptions` last (timeout, extra headers, a retry policy for this call, an idempotency key) and returns the result as the plain method does.").line();
  }
  emitPagination(writer, ir, crate, plan);
  emitErrors(writer, ir, crate, plan);
  writer.line("## Testing").line().line(`Test helpers: \`${crate}::mock::mock_client\` and \`mock::examples\`.`).line();
  if (input.async === true) {
    writer.line("## Async").line();
    writer.line(`\`${crate}::AsyncClient\` has the same operations returning futures that any executor can await (tokio, async-std, …). The standard library has no executor or async I/O, so each call runs the blocking client on a worker of a bounded pool shared by all async clients (8 threads) and wakes the task when it is done; dropping a future whose call has not started cancels it, a running call finishes and its result is discarded; an open event stream or paginated iteration holds one worker until it ends or is dropped. The \`<name>_with\` variants take a \`&CallOptions\`. Test helper: \`mock::async_mock_client\`.`).line();
  }
  return writer.toString();
}
