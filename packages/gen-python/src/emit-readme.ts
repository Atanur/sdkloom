// README.md of the generated package: installation, configuration, operations, pagination and error handling. Every
// ```python block is a complete script whose imports resolve and whose client calls exist (see readmeExamples).

import { markdownTable, splitLines, type CodeWriter } from "@sdkloom/codegen";
import { pagedItems, readmePlan, type ExampleCall, type ExampleLiteral, type Ir, type Operation, type ReadmePlan } from "@sdkloom/ir";
import { asyncClientName, clientName, configFields, configType, parameters, returnsType } from "./emit-client.ts";
import { errorClass, python } from "./emit-models.ts";
import type { PythonInput } from "./generate.ts";
import { pyType, snake, str } from "./names.ts";
import type { Param } from "./style.ts";

/** The language tag of the README blocks that are complete programs. */
export const README_LANGUAGE = "python";

function literal(value: ExampleLiteral): string {
  if (value.type === "string") return str(String(value.value));
  return value.type === "bool" ? "True" : String(value.value);
}

/** Path parameters are positional, every other required parameter is passed by name. */
function callArgs(call: ExampleCall): string {
  const path = call.args.filter((arg) => arg.in === "path").map((arg) => literal(arg.literal));
  const named = call.args.filter((arg) => arg.in !== "path").map((arg) => `${snake(arg.name)}=${literal(arg.literal)}`);
  return [...path, ...named].join(", ");
}

function invocation(call: ExampleCall, suffix = ""): string {
  return `client.${snake(call.operation.name)}${suffix}(${callArgs(call)})`;
}

function clientArguments(plan: ReadmePlan): string {
  return plan.config.map((entry) => `${snake(entry.field.name)}=${entry.env === undefined ? literal(entry.literal as ExampleLiteral) : `os.environ[${str(entry.env)}]`}`).join(", ");
}

/** The import lines of an example; MODULE is replaced by the package's import name when the block is written. */
function imports(plan: ReadmePlan, names: readonly string[]): string[] {
  const environment = plan.config.some((entry) => entry.env !== undefined);
  return [...(environment ? ["import os", ""] : []), `from MODULE import ${[...names].sort().join(", ")}`];
}

function renderParams(params: readonly Param[]): string {
  return params
    .filter((param) => param === "*" || param[0] !== "self")
    .map((param) => (param === "*" ? "*" : `${param[0]}${param[1] === undefined ? "" : `: ${param[1]}`}${param[2] === undefined ? "" : ` = ${param[2]}`}`))
    .join(", ");
}

function operationRow(ir: Ir, operation: Operation): string[] {
  const returns = operation.events === undefined ? returnsType(operation) : "Iterator[ServerSentEvent]";
  return [
    `\`client.${snake(operation.name)}(${renderParams(parameters(ir, operation).params)}) -> ${returns}\``,
    `\`${operation.method} ${operation.path}\``,
    operation.deprecated === undefined ? (operation.doc ?? "") : `Deprecated: ${operation.deprecated}`,
  ];
}

function builtInOptions(ir: Ir): string[][] {
  const rows = [
    ["server", "`str`", `Named server: ${ir.servers.map((server) => `\`${server.name}\``).join(", ")}. Defaults to \`${ir.defaultServer}\`.`],
    ["base_url", "`Optional[str]`", "Replaces the server URL, e.g. for a proxy or a local mock."],
    ["transport", "`Optional[Transport]`", "Sends requests. Defaults to a transport that keeps one connection per origin and thread; call `client.close()` (or use `with`) to release them."],
    ["timeout_ms", "`int`", "Per-request timeout in milliseconds. Defaults to 60000."],
    ["retry", "`Optional[RetryPolicy]`", "Retries (off by default): `RetryPolicy(max_retries=3)` repeats a 408, 429, 5xx or a network or timeout failure with backoff and `Retry-After`; a `POST` or `PATCH` only with an idempotency key, `auto_idempotency_key=True` or `retry_non_idempotent=True`. `CallOptions(retry=..., idempotency_key=...)` replaces it per call."],
    ["max_redirects", "`int`", "Redirects followed per attempt (301, 302, 303, 307, 308; never from https to http; credentials dropped across origins). Defaults to 5; 0 turns following off."],
    ["allowed_pagination_origins", "`Sequence[str]`", "Extra origins a `Link` pagination URL may point to."],
    ["middleware", "`Sequence[MiddlewareEntry]`", "Your own middleware, run after the SDK's."],
    ["on_event", "`EventListener` or `Sequence[EventListener]`", "One listener or a list; receives `request.start`, `request.retry`, `request.end`, `request.error` and events emitted by middleware."],
    ["tracer", "`Optional[Tracer]`", "Starts a span per call and sends its `traceparent` header (OpenTelemetry adapter)."],
    ["clock", "`Any`", "Time source, replaced in tests."],
    ["proxy", "`Optional[str]`", "Proxy URL for the default transport (connections are not kept open through a proxy)."],
    ["ssl_context", "`Optional[ssl.SSLContext]`", "TLS settings for the default transport."],
  ];
  const versions = ir.apiVersions;
  if (versions !== undefined) rows.push(["api_version", "`Optional[str]`", `API version, sent as \`${versions.header}\`: ${versions.values.map((value) => `\`${value}\``).join(", ")}. Defaults to \`${versions.values.at(-1) ?? ""}\`.`]);
  return rows;
}

function code(writer: CodeWriter, module: string, lines: readonly string[]): void {
  writer.line("```python");
  lines.forEach((line) => writer.line(line.replace("MODULE", module)));
  writer.line("```").line();
}

function emitQuickStart(writer: CodeWriter, ir: Ir, plan: ReadmePlan, input: PythonInput): void {
  writer.line("## Quick start").line();
  if (!plan.ready) {
    writer.line(`Create a \`${clientName(ir)}\` with the options listed under [Configuration](#configuration), then call the operations listed under [Operations](#operations).`).line();
    return;
  }
  const lines = [...imports(plan, [clientName(ir)]), "", `client = ${clientName(ir)}(${clientArguments(plan)})`];
  if (plan.call !== undefined) {
    const returns = plan.call.operation.returns !== undefined;
    lines.push("", returns ? `result = ${invocation(plan.call)}` : invocation(plan.call), ...(returns ? ["print(result)"] : []));
  }
  code(writer, input.module, lines);
}

function emitConfiguration(writer: CodeWriter, ir: Ir, plan: ReadmePlan): void {
  writer.line("## Configuration").line();
  const options = configFields(ir).map((field) => [snake(field.name), `\`${configType(field)}\``, field.optional ? "no" : "yes", field.doc ?? ""]);
  const builtIn = builtInOptions(ir).map((row) => [row[0] ?? "", row[1] ?? "", "no", row[2] ?? ""]);
  writer.line(`\`${clientName(ir)}(...)\` takes keyword arguments:`).line();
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
  const credentials = configFields(ir).filter((field) => field.credential === true).map((field) => `\`${snake(field.name)}\``);
  if (credentials.length > 0) {
    writer.line(`${credentials.join(", ")} can also be a function that returns the text, for a token that changes: it is called before every request that uses it, so the client always sends the current one (the async client also accepts an \`async def\` function). If the function raises, the call fails with a \`CredentialError\` that names the field, never its value.`).line();
  }
}

function emitPagination(writer: CodeWriter, ir: Ir, plan: ReadmePlan, input: PythonInput): void {
  const paginated = ir.operations.filter((operation) => operation.paginate !== undefined);
  if (paginated.length === 0) return;
  writer.line("## Pagination").line();
  writer.line("A paginated operation returns one page. Each also has an `_all` variant that fetches the next page as you iterate:").line();
  const rows = paginated.map((operation) => [`\`client.${snake(operation.name)}_all(${renderParams(parameters(ir, operation).params)})\``, `\`${pyType(pagedItems(ir, operation).item)}\``, `\`${operation.paginate?.kind ?? ""}\``]);
  markdownTable(["Method", "Yields", "Pages by"], rows).forEach((line) => writer.line(line));
  writer.line();
  if (plan.paged === undefined || !plan.ready) return;
  code(writer, input.module, [...imports(plan, [clientName(ir)]), "", `client = ${clientName(ir)}(${clientArguments(plan)})`, "", `for item in ${invocation(plan.paged, "_all")}:`, "    print(item)"]);
  if (input.async !== true) return;
  const lines = ["import asyncio", ...imports(plan, [asyncClientName(ir)]), "", "", "async def main() -> None:", `    client = ${asyncClientName(ir)}(${clientArguments(plan)})`, `    async for item in ${invocation(plan.paged, "_all")}:`, "        print(item)", "", "", "asyncio.run(main())"];
  code(writer, input.module, lines);
}

function emitErrors(writer: CodeWriter, ir: Ir, plan: ReadmePlan, input: PythonInput): void {
  writer.line("## Error handling").line();
  const declared = [...new Set(ir.operations.flatMap((operation) => operation.errors.map((error) => error.name)))].sort();
  writer.line("A response outside 2xx raises `ApiError` (`status`, `body`, `request_id`, `retryable`); a request that gets no response raises `TransportError`.");
  if (declared.length > 0) writer.line(`Declared errors are subclasses of \`ApiError\`: ${declared.map((name) => `\`${errorClass(name)}\``).join(", ")}.`);
  writer.line();
  const failing = plan.failing;
  if (failing === undefined || !plan.ready) return;
  const error = failing.error;
  const lines = [
    ...imports(plan, [clientName(ir), "ApiError", "TransportError", ...(error === undefined ? [] : [errorClass(error.name)])]),
    "",
    `client = ${clientName(ir)}(${clientArguments(plan)})`,
    "",
    "try:",
    `    ${invocation(failing.call)}`,
    ...(error === undefined ? [] : [`except ${errorClass(error.name)} as error:`, `    print("HTTP ${error.status}:", error.body)`]),
    "except ApiError as error:",
    '    print("HTTP %s, request %s, retryable: %s" % (error.status, error.request_id, error.retryable))',
    "except TransportError as error:",
    '    print("no response:", error.reason)',
  ];
  code(writer, input.module, lines);
}

function emitTesting(writer: CodeWriter, plan: ReadmePlan, input: PythonInput): void {
  writer.line("## Testing").line();
  const call = plan.call;
  const returns = call?.operation.returns;
  if (call === undefined || returns?.kind !== "ref") {
    writer.line(`\`mock_client\` and \`examples\` from \`${input.module}.testing\` give a client that answers from a mock instead of the network.`).line();
    return;
  }
  const lines = ["from MODULE.testing import examples, mock_client", "", "client, mock = mock_client()", `mock.${snake(call.operation.name)}.returns(examples.${snake(returns.name)}())`, "", `result = ${invocation(call)}`, "print(result)"];
  code(writer, input.module, lines);
}

export function emitReadme(input: PythonInput): string {
  const { ir } = input;
  const plan = readmePlan(ir);
  const writer = python().line(`# ${input.packageName}`).line();
  splitLines(ir.doc ?? "").forEach((line) => writer.line(line));
  writer.line().line(`> Generated by sdkloom ${input.sdkloomVersion} from \`${input.source}\`. Do not edit by hand: run \`sdkloom build\`.`).line();
  writer.line("## Installation").line().line("```sh").line(`pip install ${input.packageName}`).line("```").line();
  writer.line(`Standard library only. Python ${input.kit.supports}.`).line();
  emitQuickStart(writer, ir, plan, input);
  emitConfiguration(writer, ir, plan);
  writer.line("## Operations").line();
  if (ir.operations.length === 0) writer.line("The API definition has no operations yet.").line();
  else {
    markdownTable(["Method", "HTTP", "Description"], ir.operations.map((operation) => operationRow(ir, operation))).forEach((line) => writer.line(line));
    writer.line().line("Path parameters and the body are positional; every other parameter is keyword-only. Every method also takes `options=CallOptions(...)`. `client.raw` has the same operations returning `RawResult(data, response)`, so the HTTP status and headers are available.").line();
  }
  emitPagination(writer, ir, plan, input);
  emitErrors(writer, ir, plan, input);
  emitTesting(writer, plan, input);
  if (input.async === true) {
    const asyncClient = asyncClientName(ir);
    writer
      .line("## Async")
      .line()
      .line(`\`${asyncClient}\` has the same operations as coroutines (\`await client.get(...)\`), \`async for\` iteration for pagination, event streams and the chunks of a stream result (\`async for chunk in await client.download(...)\`), and \`from ${input.module}.testing import async_mock_client\`. The standard library has no asynchronous HTTP, so each call runs the blocking client on a worker thread of asyncio's default executor: the event loop is never blocked, but every call in flight, and every open event stream, holds a thread. Python 3.8 or later.`)
      .line();
  }
  return writer.toString();
}
