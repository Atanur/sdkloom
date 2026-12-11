// Go names, literals, comments and the IR → Go type mapping.

import { createCodeWriter, splitLines, type CodeWriter } from "@sdkloom/codegen";
import type { Field, Ir, NamedType, PrimitiveName, TypeNode } from "@sdkloom/ir";

export const go = (): CodeWriter => createCodeWriter({ indent: "\t" });

/** The package generated code imports the kit as. */
export const RUNTIME = "sdkruntime";

/** Where the kit lives in the module: internal, so the SDK's users cannot import it and its API is only what the SDK re-exports. */
export const RUNTIME_DIR = `internal/${RUNTIME}`;

/** The import path of the kit inside the generated module. */
export function runtimeImport(module: string): string {
  return `${module}/${RUNTIME_DIR}`;
}

const KEYWORDS = new Set([
  "break", "case", "chan", "const", "continue", "default", "defer", "else", "fallthrough", "for", "func", "go", "goto", "if", "import",
  "interface", "map", "package", "range", "return", "select", "struct", "switch", "type", "var",
]);

/** Go spells these as one word in capitals: userId → UserID. */
const INITIALISMS = new Set(["api", "id", "url", "uri", "http", "https", "json", "html", "ip", "sql", "uuid", "tls", "ttl"]);

function words(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter((word) => word !== "");
}

/** getPayment → GetPayment, user_id → UserID, x-request-id → XRequestID */
export function exported(name: string): string {
  const result = words(name)
    .map((word) => (INITIALISMS.has(word.toLowerCase()) ? word.toUpperCase() : word.charAt(0).toUpperCase() + word.slice(1)))
    .join("");
  return /^[0-9]/.test(result) ? `N${result}` : result;
}

/** getPayment → getPayment, Id → id; Go keywords get a trailing underscore. */
export function local(name: string): string {
  const parts = words(name);
  const result = parts.map((word, index) => (index === 0 ? word.charAt(0).toLowerCase() + word.slice(1) : INITIALISMS.has(word.toLowerCase()) ? word.toUpperCase() : word.charAt(0).toUpperCase() + word.slice(1))).join("");
  const safe = /^[0-9]/.test(result) ? `n${result}` : result;
  return KEYWORDS.has(safe) ? `${safe}_` : safe;
}

/** A Go string literal; JSON string syntax is valid Go, with Unicode line terminators escaped. */
export function str(text: string): string {
  return JSON.stringify(text).replaceAll("\u0085", "\\u0085").replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");
}

/** Doc comment lines (// …) before a declaration. */
export function doc(writer: CodeWriter, lines: readonly string[]): void {
  lines
    .flatMap(splitLines)
    .filter((line, index, all) => line !== "" || index < all.length - 1)
    .forEach((line) => writer.line(line === "" ? "//" : `// ${line}`));
}

const GO_TYPE: Readonly<Record<PrimitiveName, string>> = {
  string: "string",
  secret: "string",
  datetime: "string",
  decimal: `${RUNTIME}.Decimal`,
  int: "int64",
  int64: "int64",
  number: "float64",
  bool: "bool",
  bytes: "[]byte",
  stream: "io.Reader",
  multipart: `${RUNTIME}.MultipartForm`,
};

const DECODER: Readonly<Partial<Record<PrimitiveName, string>>> = {
  string: `${RUNTIME}.AsString`,
  secret: `${RUNTIME}.AsString`,
  datetime: `${RUNTIME}.AsString`,
  decimal: `${RUNTIME}.AsDecimal`,
  int: `${RUNTIME}.AsInteger`,
  int64: `${RUNTIME}.AsInteger`,
  number: `${RUNTIME}.AsNumber`,
  bool: `${RUNTIME}.AsBoolean`,
};

function inline(path: string): never {
  throw new Error(`${path}: inline object and union types are not supported; use model() or union()`);
}

function only(name: string, path: string): never {
  throw new Error(`${path}: ${name} values are only supported as an operation body or result`);
}

export function namedType(ir: Ir, name: string): NamedType {
  const found = ir.types.find((named) => named.name === name);
  if (found === undefined) throw new Error(`unknown type ${name}`);
  return found;
}

/** Unions and oneOfs are written by an Encode<Name> function; models by their ToJSON method. */
export function hasEncoder(ir: Ir, name: string): boolean {
  const kind = namedType(ir, name).type.kind;
  return kind === "union" || kind === "oneOf";
}

/** The Go type of a type node; prefix is "" inside the SDK package and "<pkg>." elsewhere (mocks, harness). */
export function goType(node: TypeNode, prefix = ""): string {
  switch (node.kind) {
    case "primitive":
      return GO_TYPE[node.name];
    case "enum":
      return "string";
    case "list":
      return `[]${goType(node.item, prefix)}`;
    case "map":
      return `map[string]${goType(node.value, prefix)}`;
    case "ref":
      return `${prefix}${exported(node.name)}`;
    case "object":
    case "union":
    case "oneOf":
      return inline("type");
  }
}

/** The Go type of a field or parameter: nullable is a pointer, optional is sdkruntime.Opt. */
export function fieldType(item: Pick<Field, "type" | "optional" | "nullable"> & { readonly credential?: true | undefined }, prefix = ""): string {
  const base = item.credential === true ? `${RUNTIME}.Credential` : goType(item.type, prefix);
  const nullable = item.nullable ? `*${base}` : base;
  return item.optional ? `${RUNTIME}.Opt[${nullable}]` : nullable;
}

/** A Decoder[T] expression for the node. */
export function decoder(ir: Ir, node: TypeNode, path: string, prefix = ""): string {
  switch (node.kind) {
    case "primitive":
      return DECODER[node.name] ?? only(node.name, path);
    case "enum":
      return `${RUNTIME}.AsEnum(${node.values.map(str).join(", ")})`;
    case "list":
      return `${RUNTIME}.AsList(${decoder(ir, node.item, path, prefix)})`;
    case "map":
      return `${RUNTIME}.AsMap(${decoder(ir, node.value, path, prefix)})`;
    case "ref":
      return `${prefix}Decode${exported(node.name)}`;
    case "object":
    case "union":
    case "oneOf":
      return inline(path);
  }
}

/** A func(T) any that writes a value of the node as JSON data. */
export function encoderFunc(ir: Ir, node: TypeNode, prefix = ""): string {
  switch (node.kind) {
    case "list":
      return `func(items ${goType(node, prefix)}) any { return ${RUNTIME}.EncodeList(items, ${encoderFunc(ir, node.item, prefix)}) }`;
    case "map":
      return `func(entries ${goType(node, prefix)}) any { return ${RUNTIME}.EncodeMap(entries, ${encoderFunc(ir, node.value, prefix)}) }`;
    case "ref":
      return hasEncoder(ir, node.name) ? `${prefix}Encode${exported(node.name)}` : `${RUNTIME}.Plain[${goType(node, prefix)}]`;
    default:
      return `${RUNTIME}.Plain[${goType(node, prefix)}]`;
  }
}

/** An expression writing expr (of the node's type) as JSON data. */
export function encode(ir: Ir, node: TypeNode, expr: string, prefix = ""): string {
  switch (node.kind) {
    case "list":
      return `${RUNTIME}.EncodeList(${expr}, ${encoderFunc(ir, node.item, prefix)})`;
    case "map":
      return `${RUNTIME}.EncodeMap(${expr}, ${encoderFunc(ir, node.value, prefix)})`;
    case "ref":
      return hasEncoder(ir, node.name) ? `${prefix}Encode${exported(node.name)}(${expr})` : expr;
    default:
      return expr;
  }
}

/** JSON data for a field value, honouring nullable (a pointer). */
export function encodeField(ir: Ir, item: Pick<Field, "type" | "nullable">, expr: string, prefix = ""): string {
  return item.nullable ? `${RUNTIME}.EncodeNullable(${expr}, ${encoderFunc(ir, item.type, prefix)})` : encode(ir, item.type, expr, prefix);
}

/** The decoder of an operation's JSON result: a nullable result is a pointer, nil for JSON null (or an empty body). */
export function resultDecoder(ir: Ir, operation: { readonly name: string; readonly returnsNullable?: boolean }, node: TypeNode, prefix = ""): string {
  const base = decoder(ir, node, `operations.${operation.name}.returns`, prefix);
  return operation.returnsNullable === true ? `${RUNTIME}.Nullable(${base})` : base;
}

/** The function turning a mock's result into JSON; for a nullable result it takes the pointer. */
export function resultEncoderFunc(ir: Ir, operation: { readonly returnsNullable?: boolean }, node: TypeNode, prefix = ""): string {
  if (operation.returnsNullable !== true) return encoderFunc(ir, node, prefix);
  return `func(value *${goType(node, prefix)}) any { return ${RUNTIME}.EncodeNullable(value, ${encoderFunc(ir, node, prefix)}) }`;
}

const EXAMPLE: Readonly<Partial<Record<PrimitiveName, string>>> = {
  string: str("string"),
  secret: str("secret"),
  datetime: str("2026-01-01T00:00:00Z"),
  decimal: `${RUNTIME}.Decimal("1.00")`,
  int: "1",
  int64: "1",
  number: "1.5",
  bool: "true",
};

/** A small valid example value; prefix names the SDK package. */
export function example(node: TypeNode, path: string, prefix: string, examples: string): string {
  switch (node.kind) {
    case "primitive":
      return EXAMPLE[node.name] ?? only(node.name, path);
    case "enum":
      return str(node.values[0] ?? "");
    case "list":
      return `${goType(node, prefix)}{}`;
    case "map":
      return `${goType(node, prefix)}{}`;
    case "ref":
      return `${examples}.${exported(node.name)}()`;
    case "object":
    case "union":
    case "oneOf":
      return inline(path);
  }
}
