// README.md of the generated artifact: installation, configuration, operations, pagination and error handling. Every
// ```java block is a complete class with a main method that compiles against the generated sources (see readmeExamples).

import { markdownTable, splitLines, type CodeWriter } from "@sdkloom/codegen";
import { pagedItems, readmePlan, type ExampleCall, type ExampleLiteral, type Ir, type Operation, type ReadmePlan } from "@sdkloom/ir";
import { clientName, configFields, paramsClass, resultType } from "./emit-client.ts";
import { exceptionName } from "./emit-models.ts";
import type { JavaInput } from "./generate.ts";
import { camel, java, javaType, str } from "./names.ts";

/** The language tag of the README blocks that are complete programs. */
export const README_LANGUAGE = "java";

function literal(value: ExampleLiteral): string {
  if (value.type === "string") return str(String(value.value));
  return value.type === "int" ? `${value.value}L` : String(value.value);
}

/** The arguments of a client method: path parameters, then a params object when a query or header parameter is required. */
function callArgs(call: ExampleCall): string {
  const path = call.args.filter((arg) => arg.in === "path").map((arg) => literal(arg.literal));
  const named = call.args.filter((arg) => arg.in !== "path");
  if (named.length === 0) return path.join(", ");
  const setters = named.map((arg) => `.${camel(arg.name)}(${literal(arg.literal)})`).join("");
  return [...path, `${paramsClass(call.operation)}.builder()${setters}.build()`].join(", ");
}

function resultTypeOf(operation: Operation): string | undefined {
  return operation.returns === undefined ? undefined : resultType(operation);
}

/** The imports of an example: the SDK's package, java.util for the generics it names, and any extra classes. */
function imports(input: JavaInput, types: readonly string[], extra: readonly string[]): string[] {
  const text = types.join(" ");
  return [`${input.javaPackage}.*`, ...(text.includes("List<") ? ["java.util.List"] : []), ...(text.includes("Map<") ? ["java.util.Map"] : []), ...extra].sort();
}

function builder(ir: Ir, plan: ReadmePlan): string[] {
  const client = clientName(ir);
  if (plan.config.length === 0) return [`        ${client} client = ${client}.builder().build();`];
  return [
    `        ${client} client = ${client}.builder()`,
    ...plan.config.map((entry) => `            .${camel(entry.field.name)}(${entry.env === undefined ? literal(entry.literal as ExampleLiteral) : `System.getenv(${str(entry.env)})`})`),
    "            .build();",
  ];
}

/** A complete class: imports, then main with a client and the body. */
function program(input: JavaInput, plan: ReadmePlan, types: readonly string[], body: readonly string[], extra: readonly string[] = []): string[] {
  return [...imports(input, types, extra).map((name) => `import ${name};`), "", "public class Example {", "    public static void main(String[] args) {", ...builder(input.ir, plan), ...(body.length === 0 ? [] : [""]), ...body, "    }", "}"];
}

function code(writer: CodeWriter, lines: readonly string[]): void {
  writer.line("```java");
  lines.forEach((line) => writer.line(line));
  writer.line("```").line();
}

/** The call statements: the result is printed when there is one. */
function callBody(call: ExampleCall, indent: string): string[] {
  const invocation = `client.${camel(call.operation.name)}(${callArgs(call)})`;
  const type = resultTypeOf(call.operation);
  return type === undefined ? [`${indent}${invocation};`] : [`${indent}${type} result = ${invocation};`, `${indent}System.out.println(result);`];
}

function parameterList(operation: Operation, withParams: boolean): string {
  const path = operation.params.filter((param) => param.in === "path").map((param) => `${javaType(param.type, param.name)} ${camel(param.name)}`);
  const body = operation.body === undefined ? [] : [`${javaType(operation.body, "body")} body`];
  return [...path, ...body, ...(withParams ? [`${paramsClass(operation)} params`] : [])].join(", ");
}

/** The generated overloads: one without the params object when every query and header parameter is optional. */
function overloads(operation: Operation): boolean[] {
  const named = operation.params.filter((param) => param.in !== "path");
  return named.length > 0 && !named.some((param) => !param.optional) ? [false, true] : [named.length > 0];
}

/** Whether an operation sends or returns a stream (InputStream). */
function streams(operation: Operation): boolean {
  const isStream = (node: Operation["body"]): boolean => node !== undefined && node.kind === "primitive" && node.name === "stream";
  return isStream(operation.body) || isStream(operation.returns);
}

function operationRows(operation: Operation): string[][] {
  const result = operation.events === undefined ? (resultTypeOf(operation) ?? "void") : `EventStream<${javaType(operation.events, "events")}>`;
  const description = operation.deprecated === undefined ? (operation.doc ?? "") : `Deprecated: ${operation.deprecated}`;
  return overloads(operation).map((withParams) => [`\`public ${result} ${camel(operation.name)}(${parameterList(operation, withParams)})\``, `\`${operation.method} ${operation.path}\``, description]);
}

function builtInOptions(ir: Ir): string[][] {
  const rows = [
    ["server", "`String`", `A key of \`SERVERS\`: ${ir.servers.map((server) => `\`${server.name}\``).join(", ")}. Defaults to \`${ir.defaultServer}\`.`],
    ["baseUrl", "`String`", "Replaces the server URL, e.g. for a proxy or a local mock."],
    ["transport", "`Transport`", "Sends requests. Defaults to java.net.http."],
    ["timeoutMs", "`Long`", "Per-request timeout in milliseconds; `null` for none. Defaults to 60000."],
    ["retry", "`RetryPolicy`", "Retries 408, 429, 5xx and network or timeout failures with backoff and `Retry-After`; off by default (`maxRetries` 0). A `POST` or `PATCH` is retried only with an idempotency key (`CallOptions.idempotencyKey`, or `autoIdempotencyKey`) or `retryNonIdempotent`."],
    ["maxRedirects", "`int`", "The most redirects the client follows per attempt; 0 turns following off. Defaults to 5."],
    ["middleware", "`MiddlewareEntry`", "Adds your own middleware, run after the SDK's. Can be called repeatedly."],
    ["onEvent", "`EventListener`", "Adds a listener for `request.start`, `request.retry`, `request.end`, `request.error` and events emitted by middleware. Can be called repeatedly."],
    ["onEvents", "`List<EventListener>`", "Adds several listeners at once."],
    ["tracer", "`Observe.Tracer`", "Starts a span per call and sends its `traceparent` header (OpenTelemetry adapter)."],
    ["clock", "`Clock`", "Time source, replaced in tests."],
    ["proxy", "`ProxySelector`", "Routes requests through a proxy (default transport only)."],
    ["sslContext", "`SSLContext`", "TLS settings, e.g. a private CA (default transport only)."],
    ["allowPaginationOrigin", "`String`", "Adds an origin a `Link` pagination URL may point to. Can be called repeatedly."],
  ];
  const versions = ir.apiVersions;
  if (versions !== undefined) rows.push(["apiVersion", "`String`", `API version, sent as \`${versions.header}\`: ${versions.values.map((value) => `\`${value}\``).join(", ")}. Defaults to \`${versions.values.at(-1) ?? ""}\`.`]);
  return rows;
}

function emitInstallation(writer: CodeWriter, input: JavaInput): void {
  writer.line("## Installation").line().line("Maven:").line();
  writer.line("```xml").line("<dependency>").line(`  <groupId>${input.groupId}</groupId>`).line(`  <artifactId>${input.artifactId}</artifactId>`).line(`  <version>${input.version}</version>`).line("</dependency>").line("```").line();
  writer.line("Gradle:").line().line("```kotlin").line(`implementation("${input.groupId}:${input.artifactId}:${input.version}")`).line("```").line();
  writer.line(`JDK only, compiled for Java ${input.kit.release} and runs on Java ${input.kit.release} or later.`).line();
}

function emitQuickStart(writer: CodeWriter, input: JavaInput, plan: ReadmePlan): void {
  writer.line("## Quick start").line();
  if (!plan.ready) {
    writer.line(`Create a \`${clientName(input.ir)}\` with \`${clientName(input.ir)}.builder()\` and the options listed under [Configuration](#configuration), then call the operations listed under [Operations](#operations).`).line();
    return;
  }
  const call = plan.call;
  code(writer, call === undefined ? program(input, plan, [], []) : program(input, plan, [resultTypeOf(call.operation) ?? ""], callBody(call, "        ")));
}

function emitConfiguration(writer: CodeWriter, ir: Ir, plan: ReadmePlan): void {
  writer.line("## Configuration").line();
  const options = configFields(ir).map((field) => [camel(field.name), `\`${field.credential === true ? "String` or `Credential" : javaType(field.type, field.name)}\``, field.optional ? "no" : "yes", field.doc ?? ""]);
  const builtIn = builtInOptions(ir).map((row) => [row[0] ?? "", row[1] ?? "", "no", row[2] ?? ""]);
  writer.line(`\`${clientName(ir)}.builder()\` has a setter for each option; \`build()\` creates the client:`).line();
  markdownTable(["Option", "Type", "Required", "Description"], [...options, ...builtIn]).forEach((line) => writer.line(line));
  writer.line().line("### Authentication").line();
  if (plan.options.length === 0) {
    writer.line("The API definition declares no credentials. Add headers or other request changes with your own `middleware`.").line();
    return;
  }
  const required = plan.options.some((field) => !field.optional);
  writer.line(`Credentials are builder options, set when the client is created. ${required ? "Read them from the environment instead of writing them in source code; the examples use:" : "None is required."}`).line();
  plan.config.filter((entry) => entry.env !== undefined).forEach((entry) => writer.line(`- \`${camel(entry.field.name)}\`: the \`${entry.env}\` environment variable`));
  writer.line();
}

function emitPagination(writer: CodeWriter, ir: Ir, input: JavaInput, plan: ReadmePlan): void {
  const paginated = ir.operations.filter((operation) => operation.paginate !== undefined);
  if (paginated.length === 0) return;
  writer.line("## Pagination").line();
  writer.line("A paginated operation returns one page. Each also has an `All` variant that returns an `Iterable` fetching the next page as you iterate:").line();
  const rows = paginated.flatMap((operation) =>
    overloads(operation).map((withParams) => [`\`public Iterable<${javaType(pagedItems(ir, operation).item, "item")}> ${camel(operation.name)}All(${parameterList(operation, withParams)})\``, `\`${operation.paginate?.kind ?? ""}\``]),
  );
  markdownTable(["Method", "Pages by"], rows).forEach((line) => writer.line(line));
  writer.line();
  const paged = plan.paged;
  if (paged === undefined || !plan.ready) return;
  const item = javaType(pagedItems(ir, paged.operation).item, "item");
  const body = [`        for (${item} item : client.${camel(paged.operation.name)}All(${callArgs(paged)})) {`, "            System.out.println(item);", "        }"];
  code(writer, program(input, plan, [item], body));
}

function emitErrors(writer: CodeWriter, ir: Ir, input: JavaInput, plan: ReadmePlan): void {
  writer.line("## Error handling").line();
  const declared = [...new Set(ir.operations.flatMap((operation) => operation.errors.map((error) => error.name)))].sort();
  writer.line("A response outside 2xx throws `ApiException` (`status()`, `body()`, `requestId()`, `retryable()`); a request that gets no response throws `TransportException`. Both are unchecked.");
  writer.line("`TransportException.reason()` is `network`, `timeout` or `cancelled`; a cancelled call (`Cancellation.cancel()` or an interrupted thread) is never retried. Every operation also takes a `CallOptions` as its last argument (timeout, headers, retry policy, idempotency key, `Cancellation`), and the client is `AutoCloseable`: `close()` releases the connections of the transport it built.");
  if (declared.length > 0) writer.line(`Declared errors are subclasses of \`ApiException\`: ${declared.map((name) => `\`${exceptionName(name)}\``).join(", ")}.`);
  writer.line();
  const failing = plan.failing;
  if (failing === undefined || !plan.ready) return;
  const error = failing.error;
  const body = [
    "        try {",
    ...callBody(failing.call, "            "),
    ...(error === undefined ? [] : [`        } catch (${exceptionName(error.name)} error) {`, `            System.out.println("HTTP ${error.status}: " + error.body());`]),
    "        } catch (ApiException error) {",
    '            System.out.println("HTTP " + error.status() + ", request " + error.requestId() + ", retryable: " + error.retryable());',
    "        } catch (TransportException error) {",
    '            System.out.println("no response: " + error.reason());',
    "        }",
  ];
  code(writer, program(input, plan, [resultTypeOf(failing.call.operation) ?? ""], body, [`${input.javaPackage}.runtime.ApiException`, `${input.javaPackage}.runtime.TransportException`]));
}

export function emitReadme(input: JavaInput): string {
  const { ir } = input;
  const plan = readmePlan(ir);
  const writer = java().line(`# ${input.artifactId}`).line();
  splitLines(ir.doc ?? "").forEach((line) => writer.line(line));
  writer.line().line(`> Generated by sdkloom ${input.sdkloomVersion} from \`${input.source}\`. Do not edit by hand: run \`sdkloom build\`.`).line();
  emitInstallation(writer, input);
  emitQuickStart(writer, input, plan);
  emitConfiguration(writer, ir, plan);
  writer.line("## Operations").line();
  if (ir.operations.length === 0) writer.line("The API definition has no operations yet.").line();
  else {
    markdownTable(["Method", "HTTP", "Description"], ir.operations.flatMap(operationRows)).forEach((line) => writer.line(line));
    writer.line().line(`These are methods of \`${clientName(ir)}\`. \`client.raw()\` has the same operations returning \`RawResult\`, so the HTTP status and headers are available. The query and header parameters of an operation are one \`<Operation>Params\` object, made with \`<Operation>Params.builder()\`.`).line();    if (ir.operations.some(streams)) {
      writer.line("An `InputStream` body is sent as it is read, with chunked transfer coding, and an `InputStream` result is the response body as it arrives: neither is held in memory, so large uploads and downloads stay small. Read a result to the end, or close it, to release the connection. A streamed body can be sent once, so a retry of it fails instead of resending it. A `byte[]` body or result is held in memory whole.").line();
    }
  }
  emitPagination(writer, ir, input, plan);
  emitErrors(writer, ir, input, plan);
  writer.line("## Testing").line().line(`Test helpers: \`${input.javaPackage}.testing.${ir.name}Mock\` and \`${ir.name}Examples\`.`).line();
  return writer.toString();
}
