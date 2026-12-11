// README.md of the generated module: installation, configuration, operations, pagination and error handling. Every
// ```go block is a complete main package that compiles against the generated module (see readmeExamples).

import { markdownTable, splitLines, type CodeWriter } from "@sdkloom/codegen";
import { pagedItems, readmePlan, type ExampleCall, type ExampleLiteral, type Ir, type Operation, type ReadmePlan } from "@sdkloom/ir";
import { configFields, paramsType, resultKind, resultType, signature } from "./emit-client.ts";
import { errorType } from "./emit-models.ts";
import type { GoInput } from "./generate.ts";
import { exported, fieldType, go, goType, RUNTIME, str } from "./names.ts";

/** The language tag of the README blocks that are complete programs. */
export const README_LANGUAGE = "go";

function literal(value: ExampleLiteral): string {
  if (value.type === "string") return str(String(value.value));
  return String(value.value);
}

/** A credential option takes a function; the examples give it as text through StaticCredential. */
function credentialValue(credential: boolean, text: string, pkg: string): string {
  return credential ? `${pkg}.StaticCredential(${text})` : text;
}

/** The arguments: ctx, path parameters, then a params struct when the operation has query or header parameters. */
function callArgs(pkg: string, call: ExampleCall): string {
  const path = call.args.filter((arg) => arg.in === "path").map((arg) => literal(arg.literal));
  const named = call.args.filter((arg) => arg.in !== "path");
  const hasNamed = call.operation.params.some((param) => param.in !== "path");
  const params = hasNamed ? [`${pkg}.${paramsType(call.operation)}{${named.map((arg) => `${exported(arg.name)}: ${literal(arg.literal)}`).join(", ")}}`] : [];
  return ["ctx", ...path, ...params].join(", ");
}

function hasResult(operation: Operation): boolean {
  return resultKind(operation) !== undefined;
}

function newClient(pkg: string, plan: ReadmePlan): string[] {
  const options =
    plan.config.length === 0
      ? [`\tclient, err := ${pkg}.NewClient(${pkg}.Options{})`]
      : [
          `\tclient, err := ${pkg}.NewClient(${pkg}.Options{`,
          ...plan.config.map((entry) => `\t\t${exported(entry.field.name)}: ${credentialValue(entry.field.credential === true, entry.env === undefined ? literal(entry.literal as ExampleLiteral) : `os.Getenv(${str(entry.env)})`, pkg)},`),
          "\t})",
        ];
  return [...options, "\tif err != nil {", "\t\tlog.Fatal(err)", "\t}"];
}

/** A complete program: imports for what the body uses, then main with a client and the body. */
function program(input: GoInput, plan: ReadmePlan, body: readonly string[], standardImports: readonly string[]): string[] {
  const environment = plan.config.some((entry) => entry.env !== undefined);
  const standard = ["context", "log", ...standardImports, ...(environment ? ["os"] : [])].sort();
  return [
    "package main",
    "",
    "import (",
    ...standard.map((name) => `\t${str(name)}`),
    "",
    `\t${str(input.module)}`,
    ")",
    "",
    "func main() {",
    "\tctx := context.Background()",
    ...newClient(input.packageName, plan),
    "",
    ...body,
    "}",
  ];
}

function code(writer: CodeWriter, lines: readonly string[]): void {
  writer.line("```go");
  lines.forEach((line) => writer.line(line));
  writer.line("```").line();
}

function builtInOptions(ir: Ir, pkg: string): string[][] {
  const rows = [
    ["Server", "`string`", `A key of \`Servers\`: ${ir.servers.map((server) => `\`${server.name}\``).join(", ")}. Defaults to \`${ir.defaultServer}\`.`],
    ["BaseURL", "`string`", "Replaces the server URL, e.g. for a proxy or a test server."],
    ["Transport", `\`${pkg}.Transport\``, "Sends requests. Defaults to net/http."],
    ["TimeoutMs", "`Opt[int64]`", `Per-call timeout in milliseconds, set with \`${pkg}.Some(int64(5000))\`. Defaults to 60000.`],
    ["Retry", `\`${pkg}.RetryPolicy\``, `Retries a 408, 429 or 5xx response or a network or timeout failure; off unless \`MaxRetries\` is set. A call's \`${pkg}.WithRetry(...)\` replaces it; \`${pkg}.WithIdempotencyKey(...)\` sets a call's idempotency key.`],
    ["MaxRedirects", "`Opt[int]`", `Redirects one attempt follows, set with \`${pkg}.Some(0)\`. Defaults to 5; 0 turns following off.`],
    ["AllowedPaginationOrigins", "`[]string`", "Extra origins a `Link` pagination URL may point to."],
    ["Middleware", `\`[]${pkg}.MiddlewareEntry\``, "Your own middleware, run after the SDK's."],
    ["OnEvent", `\`${pkg}.EventListener\``, "Receives `request.start`, `request.retry`, `request.end`, `request.error` and events emitted by middleware."],
    ["OnEvents", `\`[]${pkg}.EventListener\``, "More listeners; they run after OnEvent."],
    ["Tracer", `\`${pkg}.Tracer\``, "Starts a span per call and sends its `traceparent` header (OpenTelemetry adapter)."],
    ["Clock", `\`${pkg}.Clock\``, "Time source, replaced in tests."],
    ["Proxy", "`string`", "Proxy URL for the default transport."],
    ["TLSConfig", "`*tls.Config`", "TLS settings for the default transport."],
  ];
  const versions = ir.apiVersions;
  if (versions !== undefined) rows.push(["APIVersion", "`string`", `API version, sent as \`${versions.header}\`: ${versions.values.map((value) => `\`${value}\``).join(", ")}. Defaults to \`${versions.values.at(-1) ?? ""}\`.`]);
  return rows;
}

function operationRow(operation: Operation): string[] {
  const result = hasResult(operation) || operation.events !== undefined ? `(${resultType(operation)}, error)` : "error";
  return [
    // The kit is internal to the module: the README names its types the way the package's own documentation does.
    `\`func (c *Client) ${exported(operation.name)}(${signature(operation).declaration}) ${result}\``.replaceAll(`${RUNTIME}.`, ""),
    `\`${operation.method} ${operation.path}\``,
    operation.deprecated === undefined ? (operation.doc ?? "") : `Deprecated: ${operation.deprecated}`,
  ];
}

function emitQuickStart(writer: CodeWriter, input: GoInput, plan: ReadmePlan): void {
  writer.line("## Quick start").line();
  if (!plan.ready) {
    writer.line("Create a client with `NewClient` and the options listed under [Configuration](#configuration), then call the operations listed under [Operations](#operations).").line();
    return;
  }
  const call = plan.call;
  if (call === undefined) {
    code(writer, program(input, plan, ["\t_ = client"], []));
    return;
  }
  const name = `client.${exported(call.operation.name)}(${callArgs(input.packageName, call)})`;
  if (hasResult(call.operation)) {
    code(writer, program(input, plan, [`\tresult, err := ${name}`, "\tif err != nil {", "\t\tlog.Fatal(err)", "\t}", "\tfmt.Println(result)"], ["fmt"]));
    return;
  }
  code(writer, program(input, plan, [`\tif err := ${name}; err != nil {`, "\t\tlog.Fatal(err)", "\t}"], []));
}

function emitConfiguration(writer: CodeWriter, ir: Ir, plan: ReadmePlan, pkg: string): void {
  writer.line("## Configuration").line();
  const options = configFields(ir).map((field) => [exported(field.name), `\`${fieldType({ type: field.type, optional: field.optional, nullable: false, credential: field.credential }).replaceAll(`${RUNTIME}.`, "")}\``, field.optional ? "no" : "yes", field.doc ?? ""]);
  const builtIn = builtInOptions(ir, pkg).map((row) => [row[0] ?? "", row[1] ?? "", "no", row[2] ?? ""]);
  writer.line("`NewClient(Options{...})` takes these options; the zero value of an option means its default:").line();
  markdownTable(["Option", "Type", "Required", "Description"], [...options, ...builtIn]).forEach((line) => writer.line(line));
  writer.line().line("### Authentication").line();
  if (plan.options.length === 0) {
    writer.line("The API definition declares no credentials. Add headers or other request changes with your own `Middleware`.").line();
    return;
  }
  const required = plan.options.some((field) => !field.optional);
  writer.line(`Credentials are client options, set when the client is created. ${required ? "Read them from the environment instead of writing them in source code; the examples use:" : "None is required."}`).line();
  plan.config.filter((entry) => entry.env !== undefined).forEach((entry) => writer.line(`- \`${exported(entry.field.name)}\`: the \`${entry.env}\` environment variable`));
  if (plan.config.some((entry) => entry.field.credential === true)) {
    writer.line("A credential option (marked `Credential` above) takes a function that returns the secret; it is called before every request, so a token can be refreshed. Use `StaticCredential(text)` for a fixed value. An error from the function fails the call with a `*CredentialError` that names the middleware and the option, never the secret.").line();
  }
  writer.line();
}

function emitPagination(writer: CodeWriter, ir: Ir, input: GoInput, plan: ReadmePlan): void {
  const paginated = ir.operations.filter((operation) => operation.paginate !== undefined);
  if (paginated.length === 0) return;
  writer.line("## Pagination").line();
  writer.line("A paginated operation returns one page. Each also has an `All` variant that returns a `Pager` fetching the next page as you iterate:").line();
  const rows = paginated.map((operation) => [`\`func (c *Client) ${exported(operation.name)}All(${signature(operation).declaration}) *Pager[${goType(pagedItems(ir, operation).item)}]\``.replaceAll(`${RUNTIME}.`, ""), `\`${operation.paginate?.kind ?? ""}\``]);
  markdownTable(["Method", "Pages by"], rows).forEach((line) => writer.line(line));
  writer.line();
  if (plan.paged === undefined || !plan.ready) return;
  const body = [`\tpager := client.${exported(plan.paged.operation.name)}All(${callArgs(input.packageName, plan.paged)})`, "\tfor pager.Next() {", "\t\tfmt.Println(pager.Item())", "\t}", "\tif err := pager.Err(); err != nil {", "\t\tlog.Fatal(err)", "\t}"];
  code(writer, program(input, plan, body, ["fmt"]));
}

function emitErrors(writer: CodeWriter, ir: Ir, input: GoInput, plan: ReadmePlan): void {
  writer.line("## Error handling").line();
  const declared = [...new Set(ir.operations.flatMap((operation) => operation.errors.map((error) => error.name)))].sort();
  writer.line(`A response outside 2xx is returned as a \`*${input.packageName}.APIError\` (\`Status\`, \`Body\`, \`RequestID\`, \`Retryable()\`); a request that gets no response as a \`*${input.packageName}.TransportError\`. Tell them apart with \`errors.As\`.`);
  if (declared.length > 0) writer.line(`Declared errors wrap the \`APIError\`: ${declared.map((name) => `\`${errorType(name)}\``).join(", ")}.`);
  writer.line();
  const failing = plan.failing;
  if (failing === undefined || !plan.ready) return;
  const error = failing.error;
  const call = `client.${exported(failing.call.operation.name)}(${callArgs(input.packageName, failing.call)})`;
  const body = [
    hasResult(failing.call.operation) ? `\t_, err = ${call}` : `\terr = ${call}`,
    ...(error === undefined ? [] : [`\tvar declared *${input.packageName}.${errorType(error.name)}`]),
    `\tvar apiErr *${input.packageName}.APIError`,
    `\tvar transportErr *${input.packageName}.TransportError`,
    "\tswitch {",
    ...(error === undefined ? [] : ["\tcase errors.As(err, &declared):", `\t\tfmt.Println("HTTP ${error.status}:", declared.Body)`]),
    "\tcase errors.As(err, &apiErr):",
    '\t\tfmt.Printf("HTTP %d, request %v, retryable: %t\\n", apiErr.Status, apiErr.RequestID, apiErr.Retryable())',
    "\tcase errors.As(err, &transportErr):",
    '\t\tfmt.Println("no response:", transportErr.Reason)',
    "\tcase err != nil:",
    "\t\tlog.Fatal(err)",
    "\t}",
  ];
  code(writer, program(input, plan, body, ["errors", "fmt"]));
}

export function emitReadme(input: GoInput): string {
  const { ir } = input;
  const plan = readmePlan(ir);
  const writer = go().line(`# ${input.module}`).line();
  splitLines(ir.doc ?? "").forEach((line) => writer.line(line));
  writer.line().line(`> Generated by sdkloom ${input.sdkloomVersion} from \`${input.source}\`. Do not edit by hand: run \`sdkloom build\`.`).line();
  writer.line("## Installation").line().line("```sh").line(`go get ${input.module}`).line("```").line();
  writer.line(`Standard library only. Go ${input.kit.supports}.`).line();
  emitQuickStart(writer, input, plan);
  emitConfiguration(writer, ir, plan, input.packageName);
  writer.line("## Operations").line();
  if (ir.operations.length === 0) writer.line("The API definition has no operations yet.").line();
  else {
    markdownTable(["Method", "HTTP", "Description"], ir.operations.map(operationRow)).forEach((line) => writer.line(line));
    writer.line().line(`Every method takes a \`context.Context\` first and optional \`${input.packageName}.CallOption\`s last. \`client.Raw()\` has the same operations returning the response too, so the HTTP status and headers are available.`).line();
  }
  emitPagination(writer, ir, input, plan);
  emitErrors(writer, ir, input, plan);
  writer.line("## Testing").line().line(`Test helpers: \`${input.module}/${input.packageName}mock\` (\`${input.packageName}mock.New\`, \`${input.packageName}mock.Examples\`).`).line();
  return writer.toString();
}
