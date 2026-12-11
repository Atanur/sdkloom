// README.md of the generated package: installation, configuration, operations, pagination and error handling. Every
// ```csharp block is a complete program of top-level statements that compiles against the generated library (see
// readmeExamples).

import { markdownTable, splitLines, type CodeWriter } from "@sdkloom/codegen";
import { pagedItems, readmePlan, type ExampleCall, type ExampleLiteral, type Ir, type Operation, type ReadmePlan } from "@sdkloom/ir";
import { configFields, exceptionName, methodName, optionType, paramsType, resultType, signature } from "./emit-client.ts";
import type { CSharpInput } from "./generate.ts";
import { csharp, csType, pascal, str } from "./names.ts";

/** The language tag of the README blocks that are complete programs. */
export const README_LANGUAGE = "csharp";

function literal(value: ExampleLiteral): string {
  if (value.type === "string") return str(String(value.value));
  return String(value.value);
}

/** The arguments of a client method: path parameters, then a params object when a query or header parameter is required. */
function callArgs(call: ExampleCall): string {
  const path = call.args.filter((arg) => arg.in === "path").map((arg) => literal(arg.literal));
  const named = call.args.filter((arg) => arg.in !== "path");
  if (named.length === 0) return path.join(", ");
  return [...path, `new ${paramsType(call.operation)} { ${named.map((arg) => `${pascal(arg.name)} = ${literal(arg.literal)}`).join(", ")} }`].join(", ");
}

function hasResult(ir: Ir, operation: Operation): boolean {
  return resultType(ir, operation) !== undefined;
}

/** The statements that create the client. */
function newClient(plan: ReadmePlan): string[] {
  if (plan.config.length === 0) return ["var client = new Client(new Options());"];
  return [
    "var client = new Client(new Options",
    "{",
    ...plan.config.map((entry) => `    ${pascal(entry.field.name)} = ${entry.env === undefined ? literal(entry.literal as ExampleLiteral) : `Environment.GetEnvironmentVariable(${str(entry.env)}) ?? ""`},`),
    "});",
  ];
}

/** A complete program: usings, then the client and the body as top-level statements. */
function program(input: CSharpInput, plan: ReadmePlan, body: readonly string[], runtime = false): string[] {
  return ["using System;", `using ${input.namespace};`, ...(runtime ? [`using ${input.namespace}.Runtime;`] : []), "", ...newClient(plan), ...(body.length === 0 ? [] : [""]), ...body];
}

function code(writer: CodeWriter, lines: readonly string[]): void {
  writer.line("```csharp");
  lines.forEach((line) => writer.line(line));
  writer.line("```").line();
}

function callBody(ir: Ir, call: ExampleCall, indent: string): string[] {
  const invocation = `await client.${methodName(call.operation)}(${callArgs(call)})`;
  return hasResult(ir, call.operation) ? [`${indent}var result = ${invocation};`, `${indent}Console.WriteLine(result);`] : [`${indent}${invocation};`];
}

function operationRow(ir: Ir, operation: Operation): string[] {
  const type = resultType(ir, operation);
  const returns = operation.events !== undefined ? (type ?? "") : type === undefined ? "Task" : `Task<${type}>`;
  const parameters = [...signature(ir, operation).parameters, "CallOptions? options = null", "CancellationToken cancellationToken = default"].join(", ");
  return [`\`${returns} ${methodName(operation)}(${parameters})\``, `\`${operation.method} ${operation.path}\``, operation.deprecated === undefined ? (operation.doc ?? "") : `Deprecated: ${operation.deprecated}`];
}

function builtInOptions(ir: Ir): string[][] {
  const rows = [
    ["Server", "`string?`", `A key of \`Client.Servers\`: ${ir.servers.map((server) => `\`${server.name}\``).join(", ")}. Defaults to \`${ir.defaultServer}\`.`],
    ["BaseUrl", "`string?`", "Replaces the server URL, e.g. for a proxy or a test server."],
    ["Transport", "`ITransport?`", "Sends requests. Defaults to an `HttpClientTransport` of its own, released by `Dispose`; wrap your own `HttpClient` in `HttpClientTransport` to change proxies or TLS (you dispose it)."],
    ["ClientCertificates", "`X509Certificate2Collection?`", "Client certificates for mutual TLS, offered by the default transport. Ignored when `Transport` is set."],
    ["TrustedRoots", "`X509Certificate2Collection?`", "Certificate authorities that must have issued the server's certificate, instead of the system's (default transport). Ignored when `Transport` is set."],
    ["TimeoutMs", "`long?`", "Per-call timeout in milliseconds. Defaults to 60000."],
    ["Retry", "`RetryPolicy?`", "Retries of a failed call (408, 429, 5xx, network or timeout errors; `POST` and `PATCH` only with an idempotency key). Off unless `MaxRetries` is set; `CallOptions.Retry` replaces it for one call."],
    ["MaxRedirects", "`int`", "Redirects one attempt follows (default 5; 0 follows none)."],
    ["AllowedPaginationOrigins", "`IReadOnlyList<string>`", "Extra origins a `Link` pagination URL may point to."],
    ["Middleware", "`IReadOnlyList<MiddlewareEntry>`", "Your own middleware, run after the SDK's."],
    ["OnEvent", "`EventListener?`", "Receives `request.start`, `request.retry`, `request.end`, `request.error` and events emitted by middleware; combine handlers with `+=`."],
    ["OnEvents", "`IReadOnlyList<EventListener>`", "More listeners; they run after `OnEvent`."],
    ["Tracer", "`ITracer?`", "Starts a span per call and sends its `traceparent` header (ActivitySource or OpenTelemetry adapter)."],
    ["Clock", "`IClock?`", "Time source, replaced in tests."],
  ];
  const versions = ir.apiVersions;
  if (versions !== undefined) rows.push(["ApiVersion", "`string?`", `API version, sent as \`${versions.header}\`: ${versions.values.map((value) => `\`${value}\``).join(", ")}. Defaults to \`${versions.values.at(-1) ?? ""}\`.`]);
  return rows;
}

function emitQuickStart(writer: CodeWriter, input: CSharpInput, plan: ReadmePlan): void {
  writer.line("## Quick start").line();
  if (!plan.ready) {
    writer.line("Create a `Client` with an `Options` object as listed under [Configuration](#configuration), then call the operations listed under [Operations](#operations).").line();
    return;
  }
  code(writer, program(input, plan, plan.call === undefined ? [] : callBody(input.ir, plan.call, "")));
}

function emitConfiguration(writer: CodeWriter, ir: Ir, plan: ReadmePlan): void {
  writer.line("## Configuration").line();
  const options = configFields(ir).map((field) => [pascal(field.name), `\`${optionType(ir, field)}\``, field.optional ? "no" : "yes", field.doc ?? ""]);
  const builtIn = builtInOptions(ir).map((row) => [row[0] ?? "", row[1] ?? "", "no", row[2] ?? ""]);
  writer.line("`new Client(new Options { ... })` takes these options:").line();
  markdownTable(["Option", "Type", "Required", "Description"], [...options, ...builtIn]).forEach((line) => writer.line(line));
  writer.line().line("### Authentication").line();
  if (plan.options.length === 0) {
    writer.line("The API definition declares no credentials. Add headers or other request changes with your own `Middleware`.").line();
    return;
  }
  const required = plan.options.some((field) => !field.optional);
  writer.line(`Credentials are client options, set when the client is created. ${required ? "Read them from the environment instead of writing them in source code; the examples use:" : "None is required."}`).line();
  plan.config.filter((entry) => entry.env !== undefined).forEach((entry) => writer.line(`- \`${pascal(entry.field.name)}\`: the \`${entry.env}\` environment variable`));
  writer.line();
}

function emitPagination(writer: CodeWriter, ir: Ir, input: CSharpInput, plan: ReadmePlan): void {
  const paginated = ir.operations.filter((operation) => operation.paginate !== undefined);
  if (paginated.length === 0) return;
  writer.line("## Pagination").line();
  writer.line("A paginated operation returns one page. Each also has an `AllAsync` variant that returns an `IAsyncEnumerable` fetching the next page as you iterate:").line();
  const rows = paginated.map((operation) => {
    const parameters = [...signature(ir, operation).parameters, "CancellationToken cancellationToken = default"].join(", ");
    return [`\`IAsyncEnumerable<${csType(ir, pagedItems(ir, operation).item)}> ${pascal(operation.name)}AllAsync(${parameters})\``, `\`${operation.paginate?.kind ?? ""}\``];
  });
  markdownTable(["Method", "Pages by"], rows).forEach((line) => writer.line(line));
  writer.line();
  const paged = plan.paged;
  if (paged === undefined || !plan.ready) return;
  const body = [`await foreach (var item in client.${pascal(paged.operation.name)}AllAsync(${callArgs(paged)}))`, "{", "    Console.WriteLine(item);", "}"];
  code(writer, program(input, plan, body));
}

function emitErrors(writer: CodeWriter, ir: Ir, input: CSharpInput, plan: ReadmePlan): void {
  writer.line("## Error handling").line();
  const declared = [...new Set(ir.operations.flatMap((operation) => operation.errors.map((error) => error.name)))].sort();
  writer.line("A response outside 2xx throws `ApiException` (`Status`, `Body`, `RequestId`, `Retryable`); a request that gets no response throws `TransportException`.");
  if (declared.length > 0) writer.line(`Declared errors are subclasses of \`ApiException\`: ${declared.map((name) => `\`${exceptionName(name)}\``).join(", ")}.`);
  writer.line();
  const failing = plan.failing;
  if (failing === undefined || !plan.ready) return;
  const error = failing.error;
  const body = [
    "try",
    "{",
    ...callBody(ir, failing.call, "    "),
    "}",
    ...(error === undefined ? [] : [`catch (${exceptionName(error.name)} error)`, "{", `    Console.WriteLine($"HTTP ${error.status}: {error.Body}");`, "}"]),
    "catch (ApiException error)",
    "{",
    '    Console.WriteLine($"HTTP {error.Status}, request {error.RequestId}, retryable: {error.Retryable}");',
    "}",
    "catch (TransportException error)",
    "{",
    '    Console.WriteLine($"no response: {error.Reason}");',
    "}",
  ];
  code(writer, program(input, plan, body, true));
}

export function emitReadme(input: CSharpInput): string {
  const { ir } = input;
  const plan = readmePlan(ir);
  const writer = csharp().line(`# ${input.packageId}`).line();
  splitLines(ir.doc ?? "").forEach((line) => writer.line(line));
  writer.line().line(`> Generated by sdkloom ${input.sdkloomVersion} from \`${input.source}\`. Do not edit by hand: run \`sdkloom build\`.`).line();
  writer.line("## Installation").line().line("```sh").line(`dotnet add package ${input.packageId} --version ${input.version}`).line("```").line();
  writer.line("netstandard2.1 (tested with .NET 8 and 10; also runs on .NET Core 3.0+, .NET 5-7, Mono and Unity, untested); no package dependencies. Every operation is async and takes `CallOptions` (timeout, headers, retry policy, idempotency key) and a CancellationToken. `Client` is `IDisposable`: dispose it when done.").line();
  emitQuickStart(writer, input, plan);
  emitConfiguration(writer, ir, plan);
  writer.line("## Operations").line();
  if (ir.operations.length === 0) writer.line("The API definition has no operations yet.").line();
  else {
    markdownTable(["Method", "HTTP", "Description"], ir.operations.map((operation) => operationRow(ir, operation))).forEach((line) => writer.line(line));
    writer.line().line("These are methods of `Client`. `client.Raw` has the same operations returning a `RawResult`, so the HTTP status and headers are available.").line();
  }
  emitPagination(writer, ir, input, plan);
  emitErrors(writer, ir, input, plan);
  writer.line("## Testing").line().line(`Test helpers: \`${input.namespace}.Testing.MockClient.Create()\` and \`${input.namespace}.Testing.Examples\`.`).line();
  return writer.toString();
}
