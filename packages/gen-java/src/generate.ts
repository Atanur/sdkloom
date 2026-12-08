// Generates the Java SDK as an in-memory file tree (Maven layout, no dependencies).

import { createFileTree, sha256, splitLines, type FileTree, type LockBlockInput } from "@sdkloom/codegen";
import type { Ir } from "@sdkloom/ir";
import { parseBlocks, type Block } from "@sdkloom/kit";
import { javaName, transpileLogic, transpileMiddleware, TranspileError } from "@sdkloom/transpile";
import { clientName, emitClient, emitHeaders, emitParams, paramsClass } from "./emit-client.ts";
import { emitModels } from "./emit-models.ts";
import { emitReadme } from "./emit-readme.ts";
import { emitExamples, emitMock } from "./emit-testing.ts";
import { emitWebhooks, webhooksClass } from "./emit-webhooks.ts";
import { java, javadoc, pascal } from "./names.ts";

export interface JavaKit {
  readonly name: string;
  readonly version: string;
  readonly supports: string;
  /** Files of the kit's runtime package, e.g. { path: "HttpRequest.java", text }. */
  readonly files: readonly { readonly path: string; readonly text: string }[];
  /** The Java release the SDK is compiled for, e.g. "11" or "8". */
  readonly release: string;
  /** The runtime class the client uses when given no transport, e.g. "JdkTransport". */
  readonly transport: string;
}

export interface JavaInput {
  readonly ir: Ir;
  readonly kit: JavaKit;
  /** Java package of the SDK, e.g. "com.acme.payments". */
  readonly javaPackage: string;
  readonly groupId: string;
  readonly artifactId: string;
  readonly version: string;
  readonly sdkloomVersion: string;
  readonly source: string;
  /** Middleware name → TypeScript source (Function.prototype.toString), transpiled to Java. */
  readonly middlewareSources: ReadonlyMap<string, string>;
  /** Logic function name → its source; empty without logic functions. */
  readonly logicSources?: ReadonlyMap<string, string>;
  /** Text of custom/java/Middlewares.java: native methods that replace transpiled ones of the same name. */
  readonly middleware?: string;
}

export interface JavaOutput {
  readonly files: FileTree;
  readonly trace: ReadonlyMap<string, readonly string[]>;
  readonly blocks: readonly LockBlockInput[];
}

/** The package the kit's sources are written in; vendoring moves them into <javaPackage>.runtime. */
export const KIT_PACKAGE = "dev.sdkloom.runtime";
const TAG_LINE = /^\s*\/\/\s*@([a-z][a-z-]*)\b/;
const JAVA_PACKAGE = /^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)*$/;

function blockDoc(block: Block, kit: JavaKit): string[] {
  return [
    block.summary ?? "",
    "",
    `Supported versions: Java ${block.versions ?? kit.supports}`,
    "Sources:",
    ...block.sources.flatMap((source) => [`  [${source.index}] ${source.url}`, ...block.quotes.filter((quote) => quote.index === source.index).map((quote) => `      "${quote.text}"`)]),
    `  Retrieved: ${block.retrieved ?? "unknown"}`,
    `Provenance: block ${block.id} · kit ${kit.name} ${kit.version} · sha256:${sha256(block.code).slice(0, 12)}`,
  ];
}

function vendor(file: { readonly path: string; readonly text: string }, kit: JavaKit, header: string, pkg: string): { text: string; blocks: readonly Block[] } {
  const parsed = parseBlocks(file.text, { commentPrefix: "//", file: file.path });
  if (parsed.errors.length > 0) throw new Error(`kit file ${file.path} is invalid: ${parsed.errors.map((error) => error.message).join("; ")}`);
  const writer = java().line(header);
  let index = 0;
  let inMetadata = false;
  for (const line of file.text.split("\n")) {
    const tag = TAG_LINE.exec(line)?.[1];
    if (tag === "block") {
      const block = parsed.blocks[index];
      index += 1;
      inMetadata = true;
      if (block !== undefined) blockDoc(block, kit).forEach((text) => writer.line(text === "" ? "//" : `// ${text}`));
      continue;
    }
    if (tag === "end" || (inMetadata && tag !== undefined)) continue;
    inMetadata = false;
    writer.line(line.replaceAll(KIT_PACKAGE, `${pkg}.runtime`));
  }
  return { text: writer.toString(), blocks: parsed.blocks };
}

const CUSTOM_FILE = "custom/java/Middlewares.java";

/** Middleware the author wrote natively in custom/java/Middlewares.java. */
export function nativeMiddleware(ir: Ir, custom: string | undefined): Set<string> {
  return new Set(ir.middlewares.map((entry) => entry.name).filter((name) => custom !== undefined && new RegExp(`\\bstatic\\s+HttpResponse\\s+${javaName(name)}\\s*\\(`).test(custom)));
}

function transpile(ir: Ir, name: string, sources: ReadonlyMap<string, string>): string {
  const middleware = ir.middlewares.find((candidate) => candidate.name === name);
  const source = sources.get(name);
  if (middleware === undefined || source === undefined) throw new Error(`middleware ${name} has no source to transpile`);
  try {
    return transpileMiddleware({ name, source, config: middleware.config }, "java", logicOptions(ir));
  } catch (error: unknown) {
    if (!(error instanceof TranspileError)) throw error;
    throw new Error(
      `${error.message}\nTo keep this middleware as written, write static HttpResponse ${javaName(name)}(HttpRequest request, Next next, Context ctx) in ${CUSTOM_FILE}; it replaces the transpiled one.`,
    );
  }
}

const MIDDLEWARE_IMPORTS = ["Context", "HttpRequest", "HttpResponse", "Js", "Json", "Next"];

function emitTranspiled(ir: Ir, sources: ReadonlyMap<string, string>, native: ReadonlySet<string>, header: string, pkg: string): string | undefined {
  const names = ir.middlewares.map((entry) => entry.name).filter((name) => !native.has(name));
  if (names.length === 0) return undefined;
  const writer = java().line(header).line(`package ${pkg};`).line();
  ["java.util.List", "java.util.Map", ...MIDDLEWARE_IMPORTS.map((name) => `${pkg}.runtime.${name}`)].sort().forEach((name) => writer.line(`import ${name};`));
  writer.line().line("/** Middleware transpiled from the TypeScript definition (spec/subset.md); methods in custom/java/Middlewares.java replace these. */").line("final class TranspiledMiddlewares {").indent((body) => {
    body.line("private TranspiledMiddlewares() {").line("}");
    names.forEach((name) => {
      body.line();
      transpile(ir, name, sources).trimEnd().split("\n").forEach((line) => body.line(line));
    });
  });
  return writer.line("}").toString();
}

/** Middleware and logic call the project's logic functions as <Name>Logic.<name>. */
function logicOptions(ir: Ir): { readonly functions: Ir["logic"] & object; readonly logicName: (name: string) => string } {
  return { functions: ir.logic ?? [], logicName: (name) => `${logicClass(ir)}.${javaName(name)}` };
}

/** The class of the SDK's logic functions, e.g. PaymentsLogic. */
export function logicClass(ir: Ir): string {
  return `${ir.name}Logic`;
}

/** <Name>Logic.java: the definition's logic functions as public static methods, transpiled. */
function emitLogic(ir: Ir, sources: ReadonlyMap<string, string>, header: string, pkg: string): string {
  const writer = java().line(header).line(`package ${pkg};`).line();
  writer.line(`import ${pkg}.runtime.Js;`).line(`import ${pkg}.runtime.Json;`).line();
  javadoc(writer, [`Functions of the ${ir.name} API, transpiled from its definition (spec/subset.md).`]);
  writer.line(`public final class ${logicClass(ir)} {`).indent((body) => {
    body.line(`private ${logicClass(ir)}() {`).line("}");
    for (const logic of ir.logic ?? []) {
      const source = sources.get(logic.name);
      if (source === undefined) throw new Error(`logic function ${logic.name} has no source to transpile`);
      body.line();
      if (logic.doc !== undefined) javadoc(body, [logic.doc]);
      transpileLogic(logic, source, "java", logicOptions(ir)).trimEnd().split("\n").forEach((line, index) => body.line(index === 0 ? `public ${line}` : line));
    }
  });
  return writer.line("}").toString();
}

function emitCustom(custom: string, header: string, pkg: string): string {
  const writer = java().line(header).line(`// Copied from ${CUSTOM_FILE}.`).line(`package ${pkg};`).line();
  MIDDLEWARE_IMPORTS.forEach((name) => writer.line(`import ${pkg}.runtime.${name};`));
  return `${writer.line().toString()}${custom}`;
}

/** The two annotations the generated API uses; the SDK has no dependencies, so they live in its runtime package. */
function emitAnnotation(name: "Nullable" | "NonNull", header: string, pkg: string): string {
  const meaning = name === "Nullable" ? "The annotated value may be null." : "The annotated value is never null.";
  return java()
    .line(header)
    .line(`package ${pkg}.runtime;`)
    .line()
    .line("import java.lang.annotation.ElementType;")
    .line("import java.lang.annotation.Retention;")
    .line("import java.lang.annotation.RetentionPolicy;")
    .line("import java.lang.annotation.Target;")
    .line()
    .line(`/** ${meaning} Tools such as IDEs, Kotlin and NullAway read it; it has no effect at run time. */`)
    .line("@Retention(RetentionPolicy.CLASS)")
    .line("@Target({ElementType.METHOD, ElementType.PARAMETER, ElementType.FIELD})")
    .line(`public @interface ${name} {`)
    .line("}")
    .toString();
}

/** module-info.java: the SDK as a named module (Java 9 and later). The module is named like the jar's Automatic-Module-Name. */
export function emitModuleInfo(input: JavaInput, header: string, packages: readonly string[]): string {
  const writer = java().line(header).line(`/** The ${input.ir.name} SDK. */`).line(`module ${input.javaPackage} {`);
  writer.indent((body) => {
    // JdkTransport, the default transport, is built on java.net.http.
    body.line("requires java.net.http;").line();
    packages.forEach((name) => body.line(`exports ${name};`));
  });
  return writer.line("}").toString();
}

function xml(text: string): string {
  return splitLines(text).join(" ").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function emitPom(input: JavaInput): string {
  return java()
    .line('<?xml version="1.0" encoding="UTF-8"?>')
    .line(`<!-- Generated by sdkloom ${input.sdkloomVersion}. No dependencies: the SDK uses only the JDK. -->`)
    .line('<project xmlns="http://maven.apache.org/POM/4.0.0" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 https://maven.apache.org/xsd/maven-4.0.0.xsd">')
    .indent((project) =>
      project
        .line("<modelVersion>4.0.0</modelVersion>")
        .line(`<groupId>${xml(input.groupId)}</groupId>`)
        .line(`<artifactId>${xml(input.artifactId)}</artifactId>`)
        .line(`<version>${xml(input.version)}</version>`)
        .line("<packaging>jar</packaging>")
        .line(`<description>${xml(input.ir.doc ?? input.ir.name)}</description>`)
        .line("<properties>")
        .indent((properties) =>
          properties.line(`<maven.compiler.release>${input.kit.release}</maven.compiler.release>`).line("<project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>"),
        )
        .line("</properties>"),
    )
    .line("</project>")
    .toString();
}

export function generateJava(input: JavaInput): JavaOutput {
  const { ir } = input;
  const pkg = input.javaPackage;
  if (!JAVA_PACKAGE.test(pkg)) throw new Error(`"${pkg}" is not a valid Java package name; use lower case segments such as com.acme.payments`);
  // Java reads \uXXXX even in comments, so a Windows path must not reach the header with its backslashes.
  const header = `// Generated by sdkloom ${input.sdkloomVersion} from ${input.source.replaceAll("\\", "/")}. Do not edit: run \`sdkloom build\` to regenerate.`;
  const src = `src/main/java/${pkg.split(".").join("/")}`;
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
    const vendored = vendor(file, input.kit, header, pkg);
    add(`${src}/runtime/${file.path}`, vendored.text, vendored.blocks.map((block) => `block:${block.id}`));
    vendored.blocks.forEach((block) => blocks.push({ id: block.id, versions: block.versions ?? "*", code: block.code }));
  }
  (["Nullable", "NonNull"] as const).forEach((name) => add(`${src}/runtime/${name}.java`, emitAnnotation(name, header, pkg), ["config"]));
  emitModels(ir, header, pkg).forEach((text, name) => add(`${src}/${name}.java`, text, [...types, ...operations]));
  ir.operations
    .filter((operation) => operation.params.some((param) => param.in !== "path"))
    .forEach((operation) => add(`${src}/${paramsClass(operation)}.java`, emitParams(operation, header, pkg), [`ir:operations.${operation.name}`]));
  ir.operations
    .filter((operation) => operation.responseHeaders !== undefined)
    .forEach((operation) => add(`${src}/${pascal(operation.name)}Headers.java`, emitHeaders(operation, header, pkg), [`ir:operations.${operation.name}`]));
  const native = nativeMiddleware(ir, input.middleware);
  const transpiled = emitTranspiled(ir, input.middlewareSources, native, header, pkg);
  if (transpiled !== undefined) add(`${src}/TranspiledMiddlewares.java`, transpiled, ir.middlewares.filter((entry) => !native.has(entry.name)).map((entry) => `middleware:${entry.name}`));
  if (input.middleware !== undefined) add(`${src}/Middlewares.java`, emitCustom(input.middleware, header, pkg), [...native].map((name) => `middleware:${name}`));
  add(`${src}/${clientName(ir)}.java`, emitClient(ir, header, pkg, native, { name: input.artifactId, version: input.version }, input.kit.transport), ["ir:servers", ...operations]);
  if ((ir.logic ?? []).length > 0) add(`${src}/${logicClass(ir)}.java`, emitLogic(ir, input.logicSources ?? new Map(), header, pkg), (ir.logic ?? []).map((entry) => `ir:logic.${entry.name}`));
  if ((ir.webhooks ?? []).length > 0) add(`${src}/${webhooksClass(ir)}.java`, emitWebhooks(ir, header, pkg), (ir.webhooks ?? []).map((hook) => `ir:webhooks.${hook.name}`));
  add(`${src}/testing/${ir.name}Mock.java`, emitMock(ir, header, pkg), operations);
  add(`${src}/testing/${ir.name}Examples.java`, emitExamples(ir, header, pkg), types);
  // A module descriptor needs Java 9; the Java 8 variant has none.
  if (Number(input.kit.release) >= 9) add("src/main/java/module-info.java", emitModuleInfo(input, header, [pkg, `${pkg}.runtime`, `${pkg}.testing`]), ["config"]);
  add("pom.xml", emitPom(input), ["config"]);
  add("README.md", emitReadme(input), ["config", "ir"]);
  return { files: createFileTree(files), trace, blocks };
}
