// Generates the C# SDK as an in-memory file tree: one netstandard2.1 project with the vendored kit under <Ns>.Runtime.

import { createFileTree, sha256, splitLines, type FileTree, type LockBlockInput } from "@sdkloom/codegen";
import type { Ir } from "@sdkloom/ir";
import { parseBlocks, type Block } from "@sdkloom/kit";
import { csharpName, transpileLogic, transpileMiddleware, TranspileError } from "@sdkloom/transpile";
import { emitWebhooks, webhooksClass } from "./emit-webhooks.ts";
import { emitClientFile, emitErrors } from "./emit-client.ts";
import { emitMock } from "./emit-mock.ts";
import { emitModels } from "./emit-models.ts";
import { emitReadme } from "./emit-readme.ts";
import { csharp, doc, pascal } from "./names.ts";

export interface CSharpKit {
  readonly name: string;
  readonly version: string;
  readonly supports: string;
  /** Files of the kit's runtime, e.g. { path: "Http.cs", text }. */
  readonly files: readonly { readonly path: string; readonly text: string }[];
}

export interface CSharpInput {
  readonly ir: Ir;
  readonly kit: CSharpKit;
  /** NuGet package id, e.g. "Acme.Payments"; also the assembly name. */
  readonly packageId: string;
  /** Root namespace, e.g. "Acme.Payments". */
  readonly namespace: string;
  readonly version: string;
  readonly sdkloomVersion: string;
  readonly source: string;
  readonly middlewareSources: ReadonlyMap<string, string>;
  /** Logic function name → its source; empty without logic functions. */
  readonly logicSources?: ReadonlyMap<string, string>;
  /** Text of custom/csharp/Middleware.cs: native methods that replace transpiled ones of the same name. */
  readonly middleware?: string;
  /** SPDX license id for the package. */
  readonly license?: string;
}

export interface CSharpOutput {
  readonly files: FileTree;
  readonly trace: ReadonlyMap<string, readonly string[]>;
  readonly blocks: readonly LockBlockInput[];
}

const TAG_LINE = /^\s*\/\/\s*@([a-z][a-z-]*)\b/;
const NAMESPACE = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const PACKAGE_ID = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/;
const KIT_NAMESPACE = "Sdkloom.Runtime";
export const CUSTOM_FILE = "custom/csharp/Middleware.cs";

/** "acme-payments" → "Acme.Payments": the namespace when the config names none. */
export function defaultNamespace(packageId: string): string {
  return packageId
    .split(/[.\-_]+/)
    .filter((part) => part !== "")
    .map((part) => (/^[0-9]/.test(part) ? `N${part}` : part.charAt(0).toUpperCase() + part.slice(1)))
    .join(".");
}

function blockDoc(block: Block, kit: CSharpKit): string[] {
  return [
    block.summary ?? "",
    "",
    `Supported versions: .NET ${block.versions ?? kit.supports}`,
    "Sources:",
    ...block.sources.flatMap((source) => [`  [${source.index}] ${source.url}`, ...block.quotes.filter((quote) => quote.index === source.index).map((quote) => `      "${quote.text}"`)]),
    `  Retrieved: ${block.retrieved ?? "unknown"}`,
    `Provenance: block ${block.id} · kit ${kit.name} ${kit.version} · sha256:${sha256(block.code).slice(0, 12)}`,
  ];
}

function vendor(file: { readonly path: string; readonly text: string }, kit: CSharpKit, header: string, namespace: string): { text: string; blocks: readonly Block[] } {
  const parsed = parseBlocks(file.text, { commentPrefix: "//", file: file.path });
  if (parsed.errors.length > 0) throw new Error(`kit file ${file.path} is invalid: ${parsed.errors.map((error) => error.message).join("; ")}`);
  const writer = csharp().line(header);
  let index = 0;
  let inMetadata = false;
  for (const line of file.text.split("\n")) {
    const tag = TAG_LINE.exec(line)?.[1];
    const indent = /^\s*/.exec(line)?.[0] ?? "";
    if (tag === "block") {
      const block = parsed.blocks[index];
      index += 1;
      inMetadata = true;
      if (block !== undefined) blockDoc(block, kit).forEach((text) => writer.line(text === "" ? `${indent}//` : `${indent}// ${text}`));
      continue;
    }
    if (tag === "end" || (inMetadata && tag !== undefined)) continue;
    inMetadata = false;
    writer.line(line.replace(`namespace ${KIT_NAMESPACE}`, `namespace ${namespace}.Runtime`));
  }
  return { text: writer.toString(), blocks: parsed.blocks };
}

/** Middleware the author wrote natively in custom/csharp/Middleware.cs. */
export function nativeMiddleware(ir: Ir, custom: string | undefined): Set<string> {
  return new Set(ir.middlewares.map((entry) => entry.name).filter((name) => custom !== undefined && new RegExp(`Task<HttpResponse>\\s+${csharpName(name)}\\s*\\(`).test(custom)));
}

function transpile(ir: Ir, name: string, sources: ReadonlyMap<string, string>): string {
  const middleware = ir.middlewares.find((candidate) => candidate.name === name);
  const source = sources.get(name);
  if (middleware === undefined || source === undefined) throw new Error(`middleware ${name} has no source to transpile`);
  try {
    return transpileMiddleware({ name, source, config: middleware.config }, "csharp", logicOptions(ir));
  } catch (error: unknown) {
    if (!(error instanceof TranspileError)) throw error;
    throw new Error(
      `${error.message}\nTo keep this middleware as written, write public static async Task<HttpResponse> ${csharpName(name)}(HttpRequest req, Next next, Context ctx) in ${CUSTOM_FILE}; it replaces the transpiled one.`,
    );
  }
}

/** Middleware and logic call the project's logic functions as <Name>Logic.<Name>. */
function logicOptions(ir: Ir): { readonly functions: Ir["logic"] & object; readonly logicName: (name: string) => string } {
  return { functions: ir.logic ?? [], logicName: (name) => `${logicClass(ir)}.${pascal(name)}` };
}

/** The class of the SDK's logic functions, e.g. PaymentsLogic. */
export function logicClass(ir: Ir): string {
  return `${ir.name}Logic`;
}

/** <Name>Logic.cs: the definition's logic functions as public static methods, transpiled. */
function emitLogic(input: CSharpInput, header: string): string {
  const { ir } = input;
  const writer = csharp().line(header).line("// Logic functions transpiled from the TypeScript definition (spec/subset.md).");
  writer.line("#pragma warning disable CS0162, CS0168, CS0219 // transpiled code keeps the shape of its TypeScript source").line();
  ["System", `${input.namespace}.Runtime`].forEach((name) => writer.line(`using ${name};`));
  writer.line().line(`namespace ${input.namespace}`).line("{").indent((ns) => {
    doc(ns, [`Functions of the ${ir.name} API, transpiled from its definition.`]);
    ns.line(`public static class ${logicClass(ir)}`).line("{").indent((body) => {
      (ir.logic ?? []).forEach((logic, index) => {
        const source = input.logicSources?.get(logic.name);
        if (source === undefined) throw new Error(`logic function ${logic.name} has no source to transpile`);
        if (index > 0) body.line();
        if (logic.doc !== undefined) doc(body, [logic.doc]);
        transpileLogic(logic, source, "csharp", logicOptions(ir))
          .trimEnd()
          .split("\n")
          .forEach((line, lineIndex) => body.line(lineIndex === 0 ? line.replace(` ${csharpName(logic.name)}(`, ` ${pascal(logic.name)}(`) : line));
      });
    });
    ns.line("}");
  });
  return writer.line("}").toString();
}

function emitMiddleware(input: CSharpInput, header: string): string {
  const { ir } = input;
  const native = nativeMiddleware(ir, input.middleware);
  const writer = csharp().line(header).line("// Middleware transpiled from the TypeScript definition (spec/subset.md).").line(`// Methods in ${CUSTOM_FILE} replace transpiled ones of the same name.`);
  writer.line("#pragma warning disable CS0162, CS0168, CS0219, CS1998 // transpiled code keeps the shape of its TypeScript source").line();
  ["System", "System.Threading.Tasks", `${input.namespace}.Runtime`].forEach((name) => writer.line(`using ${name};`));
  writer.line().line(`namespace ${input.namespace}`).line("{").indent((ns) => {
    ns.line("internal static class Middlewares").line("{").indent((body) => {
      const methods = ir.middlewares.filter((entry) => !native.has(entry.name)).map((entry) => transpile(ir, entry.name, input.middlewareSources).trimEnd());
      if (input.middleware !== undefined) methods.push(`// Copied from ${CUSTOM_FILE}.\n${input.middleware.trimEnd()}`);
      methods.forEach((method, index) => {
        if (index > 0) body.line();
        method.split("\n").forEach((line) => body.line(line));
      });
    });
    ns.line("}");
  });
  writer.line("}");
  return writer.toString();
}

function xml(text: string): string {
  return splitLines(text).join(" ").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function emitProject(input: CSharpInput): string {
  const properties: [string, string][] = [
    ["TargetFramework", "netstandard2.1"],
    ["LangVersion", "8.0"],
    ["Nullable", "enable"],
    ["TreatWarningsAsErrors", "true"],
    // The XML documentation file ships in the package, so editors show the doc comments; members without one (CS1591) are not an error.
    ["GenerateDocumentationFile", "true"],
    ["NoWarn", "$(NoWarn);CS1591"],
    ["Deterministic", "true"],
    ["RootNamespace", input.namespace],
    ["AssemblyName", input.packageId],
    ["PackageId", input.packageId],
    ["Version", input.version],
    ["Description", input.ir.doc ?? input.ir.name],
    ...(input.license === undefined ? [] : ([["PackageLicenseExpression", input.license]] as [string, string][])),
  ];
  return csharp()
    .line('<Project Sdk="Microsoft.NET.Sdk">')
    .indent((project) => {
      project.line("<PropertyGroup>").indent((group) => properties.forEach(([name, value]) => group.line(`<${name}>${xml(value)}</${name}>`)));
      project.line("</PropertyGroup>");
      // Strong naming is opt-in and needs no change here: dotnet build -p:AssemblyOriginatorKeyFile=key.snk signs the assembly.
      project.line("<PropertyGroup Condition=\"'$(AssemblyOriginatorKeyFile)' != ''\">").indent((group) => group.line("<SignAssembly>true</SignAssembly>"));
      project.line("</PropertyGroup>");
      // The trim and AOT analyzers exist from net8.0 on; netstandard2.1 builds ignore this group instead of failing on it (NETSDK1210, NETSDK1212).
      project.line("<PropertyGroup Condition=\"$([MSBuild]::IsTargetFrameworkCompatible('$(TargetFramework)', 'net8.0'))\">").indent((group) => group.line("<IsTrimmable>true</IsTrimmable>").line("<IsAotCompatible>true</IsAotCompatible>"));
      project.line("</PropertyGroup>");
    })
    .line("</Project>")
    .toString();
}

export function generateCSharp(input: CSharpInput): CSharpOutput {
  const { ir } = input;
  if (!PACKAGE_ID.test(input.packageId)) throw new Error(`invalid NuGet package id ${input.packageId}: use letters, digits, ., - and _`);
  if (!NAMESPACE.test(input.namespace)) throw new Error(`invalid C# namespace ${input.namespace}`);
  const header = `// Generated by sdkloom ${input.sdkloomVersion} from ${input.source}. Do not edit: run \`sdkloom build\` to regenerate.`;
  const files: [string, string][] = [];
  const trace = new Map<string, readonly string[]>();
  const add = (path: string, text: string, from: readonly string[]): void => {
    files.push([path, text]);
    trace.set(path, from);
  };
  const operations = ir.operations.map((operation) => `ir:operations.${operation.name}`);
  const types = ir.types.map((named) => `ir:types.${named.name}`);

  const blocks: LockBlockInput[] = [];
  for (const file of [...input.kit.files].sort((a, b) => (a.path < b.path ? -1 : 1))) {
    const vendored = vendor(file, input.kit, header, input.namespace);
    add(`Runtime/${file.path}`, vendored.text, vendored.blocks.map((block) => `block:${block.id}`));
    vendored.blocks.forEach((block) => blocks.push({ id: block.id, versions: block.versions ?? "*", code: block.code }));
  }
  add("Models.cs", emitModels(ir, header, input.namespace), types);
  add("Errors.cs", emitErrors(ir, header, input.namespace), operations);
  add("Middleware.cs", emitMiddleware(input, header), ir.middlewares.map((entry) => `middleware:${entry.name}`));
  add("Client.cs", emitClientFile(ir, header, input.namespace, { name: input.packageId, version: input.version }), ["ir:servers", ...operations]);
  if ((ir.logic ?? []).length > 0) add(`${logicClass(ir)}.cs`, emitLogic(input, header), (ir.logic ?? []).map((entry) => `ir:logic.${entry.name}`));
  if ((ir.webhooks ?? []).length > 0) add(`${webhooksClass(ir)}.cs`, emitWebhooks(ir, header, input.namespace), (ir.webhooks ?? []).map((hook) => `ir:webhooks.${hook.name}`));
  add("Testing.cs", emitMock(ir, header, input.namespace), [...types, ...operations]);
  add(`${input.packageId}.csproj`, emitProject(input), ["config"]);
  add("README.md", emitReadme(input), ["config", "ir"]);
  return { files: createFileTree(files), trace, blocks };
}
