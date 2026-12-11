// README.md of the generated package: installation, configuration, operations, pagination and error handling. Every
// ```ts block is a complete module that type-checks against the generated sources (see readmeExamples).

import { createCodeWriter, markdownTable, splitLines, type CodeWriter } from "@sdkloom/codegen";
import { pagedItems, readmePlan, type ExampleCall, type ExampleLiteral, type Ir, type Operation, type ReadmePlan } from "@sdkloom/ir";
import { argsName, clientName, fieldType, hasArgs, returnType, signature } from "./emit-client.ts";
import type { PackageInfo } from "./emit-package.ts";
import { errorClassName, propertyKey, quote } from "./naming.ts";
import { tsType } from "./types.ts";

/** The language tag of the README blocks that are complete programs; verification type-checks each one. */
export const README_LANGUAGE = "ts";

function literal(value: ExampleLiteral): string {
  return value.type === "string" ? quote(String(value.value)) : String(value.value);
}

function argsLiteral(call: ExampleCall): string {
  if (!hasArgs(call.operation)) return "";
  return call.args.length === 0 ? "{}" : `{ ${call.args.map((arg) => `${propertyKey(arg.name)}: ${literal(arg.literal)}`).join(", ")} }`;
}

function invocation(call: ExampleCall): string {
  return `client.${call.operation.name}(${argsLiteral(call)})`;
}

function construct(writer: CodeWriter, ir: Ir, plan: ReadmePlan): void {
  if (plan.config.length === 0) {
    writer.line(`const client = new ${clientName(ir)}({});`);
    return;
  }
  writer.line(`const client = new ${clientName(ir)}({`).indent((options) =>
    plan.config.forEach((entry) => {
      const value = entry.env === undefined ? literal(entry.literal as ExampleLiteral) : `process.env[${quote(entry.env)}] ?? ""`;
      options.line(`${propertyKey(entry.field.name)}: ${value},`);
    }),
  );
  writer.line("});");
}

function builtInOptions(ir: Ir): string[][] {
  const servers = ir.servers.map((server) => quote(server.name)).join(" | ");
  const rows = [
    ["server", `\`${servers}\``, "no", `Named server. Defaults to ${quote(ir.defaultServer)}.`],
    ["baseUrl", "`string`", "no", "Replaces the server URL, e.g. for a proxy or a local mock."],
    ["transport", "`Transport`", "no", "Sends requests. Defaults to `fetch()`."],
    ["tls", "`TlsOptions`", "no", "Node.js only: trusted CA certificates (`ca`) and a client certificate and key (`cert`, `key`) for mutual TLS, as PEM text."],
    ["timeoutMs", "`number`", "no", "Per-request timeout in milliseconds. Defaults to 60000."],
    ["retry", "`RetryPolicy`", "no", "Built-in retries of 408, 429, 5xx, network errors and timeouts (POST and PATCH only with an idempotency key). Off by default."],
    ["maxRedirects", "`number`", "no", "Redirects followed per attempt; credentials are never sent to another origin. Defaults to 5; 0 turns following off."],
    ["allowedPaginationOrigins", "`readonly string[]`", "no", "Extra origins a `Link` pagination URL may point to."],
    ["middleware", "`readonly MiddlewareEntry[]`", "no", "Your own middleware, run after the SDK's and before the transport."],
    ["onEvent", "`EventListener \\| readonly EventListener[]`", "no", "One listener or a list; receives `request.start`, `request.retry`, `request.end`, `request.error` and events emitted by middleware."],
    ["tracer", "`Tracer`", "no", "Starts a span per call and sends its `traceparent` header (OpenTelemetry adapter)."],
    ["clock", "`Clock`", "no", "Time source, replaced in tests."],
  ];
  const versions = ir.apiVersions;
  if (versions !== undefined) rows.push(["apiVersion", `\`${versions.values.map(quote).join(" | ")}\``, "no", `API version, sent as \`${versions.header}\`. Defaults to ${quote(versions.values.at(-1) ?? "")}.`]);
  return rows;
}

function operationRow(operation: Operation): string[] {
  const fields = [...operation.params.map((param) => `${propertyKey(param.name)}${param.optional ? "?" : ""}: ${tsType(param.type)}`), ...(operation.body === undefined ? [] : [`body: ${tsType(operation.body)}`])];
  const result = operation.events === undefined ? `Promise<${returnType(operation)}>` : `AsyncGenerator<ServerSentEvent<${tsType(operation.events)}>>`;
  return [
    `\`${operation.name}(${signature(operation)}): ${result}\``,
    hasArgs(operation) ? `\`${argsName(operation)} = { ${fields.join("; ")} }\`` : "none",
    `\`${operation.method} ${operation.path}\``,
    operation.deprecated === undefined ? (operation.doc ?? "") : `Deprecated: ${operation.deprecated}`,
  ];
}

function emitInstallation(writer: CodeWriter, info: PackageInfo): void {
  writer.line("## Installation").line().line("```sh").line(`npm install ${info.packageName}`).line("```").line();
  writer.line(`Needs a runtime with \`fetch\`: Node.js ${info.nodeVersions}, Deno, Bun or a browser. No dependencies.`).line();
}

function emitQuickStart(writer: CodeWriter, ir: Ir, plan: ReadmePlan, info: PackageInfo): void {
  writer.line("## Quick start").line();
  if (!plan.ready) {
    writer.line(`Create a \`${clientName(ir)}\` with the options listed under [Configuration](#configuration), then call the operations listed under [Operations](#operations).`).line();
    return;
  }
  writer.line("```ts").line(`import { ${clientName(ir)} } from ${quote(info.packageName)};`).line();
  construct(writer, ir, plan);
  if (plan.call !== undefined) {
    writer.line();
    if (plan.call.operation.returns === undefined) writer.line(`await ${invocation(plan.call)};`);
    else writer.line(`const result = await ${invocation(plan.call)};`).line("console.log(result);");
  }
  writer.line("```").line();
}

function emitConfiguration(writer: CodeWriter, ir: Ir, plan: ReadmePlan): void {
  writer.line("## Configuration").line();
  const options = plan.options.map((field) => [field.name, `\`${field.credential === true ? "string | (() => string | Promise<string>)" : fieldType(field)}\``, field.optional ? "no" : "yes", field.doc ?? ""]);
  writer.line(`\`new ${clientName(ir)}(options)\` takes these options:`).line();
  markdownTable(["Option", "Type", "Required", "Description"], [...options, ...builtInOptions(ir)]).forEach((line) => writer.line(line));
  writer.line().line("### Authentication").line();
  if (plan.options.length === 0) {
    writer.line("The API definition declares no credentials. Add headers or other request changes with your own `middleware`.").line();
    return;
  }
  const required = plan.options.some((field) => !field.optional);
  writer.line(`Credentials are client options, set when the client is created. ${required ? "Read them from the environment instead of writing them in source code; the examples use:" : "None is required."}`).line();
  plan.config.filter((entry) => entry.env !== undefined).forEach((entry) => writer.line(`- \`${entry.field.name}\`: the \`${entry.env}\` environment variable`));
  writer.line();
}

function emitOperations(writer: CodeWriter, ir: Ir): void {
  writer.line("## Operations").line();
  if (ir.operations.length === 0) {
    writer.line("The API definition has no operations yet.").line();
    return;
  }
  markdownTable(["Method", "Arguments", "HTTP", "Description"], ir.operations.map(operationRow)).forEach((line) => writer.line(line));
  writer.line().line("Every method takes optional `CallOptions` last and resolves to the decoded result. `client.raw` has the same operations resolving to `{ data, response }`, so the HTTP status and headers are available.").line();
}

/** Whether the definition uses t.int64() anywhere: a model field, a parameter, a body, a result, an event or a webhook. */
function usesInt64(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(usesInt64);
  if (typeof value !== "object" || value === null) return false;
  const node = value as Readonly<Record<string, unknown>>;
  return (node["kind"] === "primitive" && node["name"] === "int64") || Object.values(node).some(usesInt64);
}

function emitInt64(writer: CodeWriter, ir: Ir): void {
  if (!usesInt64([ir.types, ir.operations, ir.webhooks])) return;
  writer.line("## 64-bit integers").line();
  writer.line("Fields and parameters the definition declares as `int64` are `bigint` in this SDK, so a value beyond 2^53 keeps every digit: write `9007199254740993n`, not a number. A plain `number` is exact only up to `Number.MAX_SAFE_INTEGER`. The SDK reads the response text itself to keep those digits, and writes a `bigint` as a JSON number; `JSON.stringify` cannot, so turn a decoded model into text with the SDK (or a replacer that returns `String(value)`) when you serialize it yourself.").line();
}

function emitPagination(writer: CodeWriter, ir: Ir, plan: ReadmePlan, info: PackageInfo): void {
  const paginated = ir.operations.filter((operation) => operation.paginate !== undefined);
  if (paginated.length === 0) return;
  writer.line("## Pagination").line();
  writer.line("A paginated operation returns one page. Each also has an `All` variant that fetches the next page as you iterate:").line();
  const rows = paginated.map((operation) => [`\`${operation.name}All(${signature(operation)})\``, `\`${tsType(pagedItems(ir, operation).item)}\``, `\`${operation.paginate?.kind ?? ""}\``]);
  markdownTable(["Method", "Yields", "Pages by"], rows).forEach((line) => writer.line(line));
  writer.line();
  if (plan.paged === undefined || !plan.ready) return;
  writer.line("```ts").line(`import { ${clientName(ir)} } from ${quote(info.packageName)};`).line();
  construct(writer, ir, plan);
  writer.line().line(`for await (const item of client.${plan.paged.operation.name}All(${argsLiteral(plan.paged)})) {`).indent((body) => body.line("console.log(item);")).line("}");
  writer.line("```").line();
}

function emitErrors(writer: CodeWriter, ir: Ir, plan: ReadmePlan, info: PackageInfo): void {
  writer.line("## Error handling").line();
  const declared = [...new Set(ir.operations.flatMap((operation) => operation.errors.map((error) => error.name)))].sort();
  writer.line("A response outside 2xx throws `ApiError` (`status`, `body`, `requestId`, `retryable`); a request that gets no response throws `TransportError`.");
  if (declared.length > 0) writer.line(`Declared errors are subclasses of \`ApiError\`: ${declared.map((name) => `\`${errorClassName(name)}\``).join(", ")}.`);
  writer.line();
  const failing = plan.failing;
  if (failing === undefined || !plan.ready) return;
  const error = failing.error;
  const names = ["ApiError", clientName(ir), "TransportError", ...(error === undefined ? [] : [errorClassName(error.name)])].sort();
  writer.line("```ts").line(`import { ${names.join(", ")} } from ${quote(info.packageName)};`).line();
  construct(writer, ir, plan);
  writer.line().line("try {").indent((body) => body.line(`await ${invocation(failing.call)};`));
  writer.line("} catch (error) {").indent((body) => {
    if (error === undefined) body.line("if (error instanceof ApiError) {");
    else body.line(`if (error instanceof ${errorClassName(error.name)}) {`).indent((branch) => branch.line(`console.error("HTTP ${error.status}:", error.body);`)).line("} else if (error instanceof ApiError) {");
    body.indent((branch) => branch.line('console.error(`HTTP ${error.status}, request ${error.requestId ?? "unknown"}, retryable: ${error.retryable}`);'));
    body.line("} else if (error instanceof TransportError) {").indent((branch) => branch.line('console.error("no response:", error.reason);'));
    body.line("} else {").indent((branch) => branch.line("throw error;")).line("}");
  });
  writer.line("}").line("```").line();
}

function emitTesting(writer: CodeWriter, info: PackageInfo, plan: ReadmePlan): void {
  writer.line("## Testing").line();
  const call = plan.call;
  const returns = call?.operation.returns;
  if (call === undefined || returns?.kind !== "ref") {
    writer.line(`\`mockClient()\` and \`examples\` from \`${info.packageName}/testing\` give a client that answers from a mock instead of the network.`).line();
    return;
  }
  writer.line("```ts").line(`import { examples, mockClient } from "${info.packageName}/testing";`).line();
  writer.line("const { client, mock } = mockClient();");
  writer.line(`mock.${call.operation.name}.returns(examples.${returns.name}());`).line();
  writer.line(`const result = await ${invocation(call)};`).line("console.log(result);").line("```").line();
}

export function emitReadme(ir: Ir, info: PackageInfo): string {
  const plan = readmePlan(ir);
  const writer = createCodeWriter().line(`# ${info.packageName}`).line();
  splitLines(ir.doc ?? "").forEach((line) => writer.line(line));
  writer.line().line(`> Generated by sdkloom ${info.sdkloomVersion} from \`${info.source}\`. Do not edit by hand: run \`sdkloom build\`.`).line();
  emitInstallation(writer, info);
  emitQuickStart(writer, ir, plan, info);
  emitConfiguration(writer, ir, plan);
  writer.line("## Servers").line();
  markdownTable(["Name", "URL"], ir.servers.map((server) => [`${server.name}${server.name === ir.defaultServer ? " (default)" : ""}`, server.url])).forEach((line) => writer.line(line));
  writer.line();
  emitOperations(writer, ir);
  emitInt64(writer, ir);
  emitPagination(writer, ir, plan, info);
  emitErrors(writer, ir, plan, info);
  emitTesting(writer, info, plan);
  writer.line("## Runtime").line().line(`TypeScript sources with no dependencies. Needs a runtime with \`fetch\`: Node.js ${info.nodeVersions}, Deno, Bun or a browser.`);
  return writer.toString();
}
