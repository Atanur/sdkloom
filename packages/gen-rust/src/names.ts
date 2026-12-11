// Rust names, literals, comments and the IR → Rust type mapping.

import { createCodeWriter, splitLines, type CodeWriter } from "@sdkloom/codegen";
import { rustString } from "@sdkloom/transpile";
import type { Field, Ir, NamedType, PrimitiveName, TypeNode } from "@sdkloom/ir";

export const rust = (): CodeWriter => createCodeWriter({ indent: "    " });

const KEYWORDS = new Set([
  "as", "async", "await", "break", "const", "continue", "crate", "dyn", "else", "enum", "extern", "false", "fn", "for", "if", "impl", "in",
  "let", "loop", "match", "mod", "move", "mut", "pub", "ref", "return", "self", "Self", "static", "struct", "super", "trait", "true", "type",
  "unsafe", "use", "where", "while", "abstract", "become", "box", "do", "final", "macro", "override", "priv", "typeof", "unsized", "virtual",
  "yield", "try",
]);

function words(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter((word) => word !== "");
}

/** Names a generated method uses for its own arguments and locals; a path parameter with one of them gets "_value". */
const LOCALS = new Set(["options", "body", "params", "args", "response", "value", "data", "client", "op", "result", "path"]);

/** A path parameter's Rust name: snake_case, never one of the generated method's own names. */
export function pathParamName(name: string): string {
  const result = snake(name);
  return LOCALS.has(result) ? `${result}_value` : result;
}

/** getPayment → get_payment, x-request-id → x_request_id; keywords get a trailing underscore. */
export function snake(name: string): string {
  const result = words(name).map((word) => word.toLowerCase()).join("_");
  const safe = /^[0-9]/.test(result) ? `n${result}` : result;
  return KEYWORDS.has(safe) ? `${safe}_` : safe;
}

/** payment-method → PaymentMethod */
export function pascal(name: string): string {
  const result = words(name).map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join("");
  return /^[0-9]/.test(result) ? `N${result}` : result;
}

/** Names a model may not take: they would hide std, prelude or runtime types the generated code uses. */
const TAKEN_TYPES = new Set(["Kind", "Runtime", "Args", "CallOptions", "Clock", "State", "EventListener", "MiddlewareEntry", "OperationSpec", "RawResult", "SdkInfo", "StdTransport", "SystemClock", "HashMap", "BTreeMap", "Arc", "Mutex", "DecodeError", "DecodeFn", "FakeClock", "MockTransport", "OperationMock", "RecordedEvent", "Transport", "Next", "Middleware", "Context", "ToJson", "Tracer", "Span", "SpanResult", "Mock", "Client", "Options", "RawClient", "Box", "Option", "Result", "Vec", "String", "Some", "None", "Ok", "Err", "Json", "Error", "Decimal", "Request", "Response", "Context", "Client", "Options", "RawClient", "Mock", "DecodeError", "BTreeMap", "Arc", "Mutex", "ToJson", "Transport", "Self"]);

/** The Rust type name of a model or union: PascalCase, with "Model" appended when it would hide another type. */
export function typeName(name: string): string {
  const result = pascal(name);
  return TAKEN_TYPES.has(result) ? `${result}Model` : result;
}

/** SCREAMING_SNAKE for constants. */
export function constant(name: string): string {
  return snake(name).replace(/_$/, "").toUpperCase();
}

/** A Rust string literal (the transpiler's escaping: Rust has no \b or \f, and \u needs braces). */
export const str = rustString;

/** A TOML basic string, for Cargo.toml: JSON's escapes are TOML's, plus DEL; lone surrogates cannot be written. */
export function toml(text: string): string {
  return JSON.stringify(text.toWellFormed()).replaceAll("\u007f", "\\u007F");
}

/** /// doc comment lines. */
export function doc(writer: CodeWriter, lines: readonly string[]): void {
  lines.flatMap(splitLines).filter((line, index, all) => line !== "" || index < all.length - 1).forEach((line) => writer.line(line === "" ? "///" : `/// ${line}`));
}

const RUST_TYPE: Readonly<Record<PrimitiveName, string>> = {
  string: "String",
  secret: "String",
  datetime: "String",
  decimal: "Decimal",
  int: "i64",
  int64: "i64",
  number: "f64",
  bool: "bool",
  bytes: "Vec<u8>",
  stream: "Vec<u8>",
  multipart: "MultipartForm",
};

const DECODER: Readonly<Partial<Record<PrimitiveName, string>>> = {
  string: "as_string",
  secret: "as_string",
  datetime: "as_string",
  decimal: "as_decimal",
  int: "as_integer",
  int64: "as_integer",
  number: "as_number",
  bool: "as_boolean",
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

export function rustType(node: TypeNode): string {
  switch (node.kind) {
    case "primitive":
      return RUST_TYPE[node.name];
    case "enum":
      return "String";
    case "list":
      return `Vec<${rustType(node.item)}>`;
    case "map":
      return `BTreeMap<String, ${rustType(node.value)}>`;
    case "ref":
      return typeName(node.name);
    case "object":
    case "union":
    case "oneOf":
      return inline("type");
  }
}

/** A field's type: nullable and optional are each an Option. */
export function fieldType(item: Pick<Field, "type" | "optional" | "nullable"> & { readonly credential?: true | undefined }): string {
  const base = item.credential === true ? "Credential" : rustType(item.type);
  const nullable = item.nullable ? `Option<${base}>` : base;
  return item.optional ? `Option<${nullable}>` : nullable;
}

/** A decoder: something callable as (&Json, &str) -> Result<T, DecodeError>. */
export function decoder(ir: Ir, node: TypeNode, path: string): string {
  switch (node.kind) {
    case "primitive":
      return DECODER[node.name] ?? only(node.name, path);
    case "enum":
      return `|v: &Json, p: &str| as_enum(v, p, &[${node.values.map(str).join(", ")}])`;
    case "list":
      return `|v: &Json, p: &str| as_list(v, p, ${decoder(ir, node.item, path)})`;
    case "map":
      return `|v: &Json, p: &str| as_map(v, p, ${decoder(ir, node.value, path)})`;
    case "ref":
      return `${typeName(node.name)}::from_json`;
    case "object":
    case "union":
    case "oneOf":
      return inline(path);
  }
}

/** Named types reachable from a type through its fields and variants. */
function reachable(ir: Ir, from: string, seen: Set<string> = new Set()): Set<string> {
  const visit = (node: TypeNode): void => {
    if (node.kind === "list") visit(node.item);
    else if (node.kind === "map") visit(node.value);
    else if (node.kind === "ref" && !seen.has(node.name)) {
      seen.add(node.name);
      reachable(ir, node.name, seen);
    }
  };
  const named = namedType(ir, from).type;
  if (named.kind === "object") named.fields.forEach((item) => visit(item.type));
  else if (named.kind === "union") named.variants.forEach((variant) => visit({ kind: "ref", name: variant.type }));
  else if (named.kind === "oneOf") named.variants.forEach(visit);
  return seen;
}

/** A model field that refers back to its own model, directly or through others, is boxed so the struct has a size. */
export function boxed(ir: Ir, owner: string, node: TypeNode): boolean {
  return node.kind === "ref" && reachable(ir, node.name).has(owner);
}

/** A model field's type: like fieldType, with recursive references boxed. */
export function modelFieldType(ir: Ir, owner: string, item: Pick<Field, "type" | "optional" | "nullable">): string {
  if (!boxed(ir, owner, item.type)) return fieldType(item);
  const base = `std::boxed::Box<${rustType(item.type)}>`;
  const nullable = item.nullable ? `Option<${base}>` : base;
  return item.optional ? `Option<${nullable}>` : nullable;
}

/** A model field's decoder: like fieldDecoder, with recursive references boxed. */
export function modelFieldDecoder(ir: Ir, owner: string, item: Pick<Field, "type" | "nullable">, path: string): string {
  if (!boxed(ir, owner, item.type)) return fieldDecoder(ir, item, path);
  const base = `|v: &Json, p: &str| ${decoder(ir, item.type, path)}(v, p).map(std::boxed::Box::new)`;
  return item.nullable ? `|v: &Json, p: &str| nullable(v, p, ${base})` : base;
}

/** The decoder of a field, with null handled for nullable fields. */
export function fieldDecoder(ir: Ir, item: Pick<Field, "type" | "nullable">, path: string): string {
  const base = decoder(ir, item.type, path);
  return item.nullable ? `|v: &Json, p: &str| nullable(v, p, ${base})` : base;
}

const EXAMPLE: Readonly<Partial<Record<PrimitiveName, string>>> = {
  string: `${str("string")}.to_string()`,
  secret: `${str("secret")}.to_string()`,
  datetime: `${str("2026-01-01T00:00:00Z")}.to_string()`,
  decimal: `Decimal::new("1.00")`,
  int: "1",
  int64: "1",
  number: "1.5",
  bool: "true",
};

/** A small valid example value. */
export function example(node: TypeNode, path: string): string {
  switch (node.kind) {
    case "primitive":
      return EXAMPLE[node.name] ?? only(node.name, path);
    case "enum":
      return `${str(node.values[0] ?? "")}.to_string()`;
    case "list":
      return "Vec::new()";
    case "map":
      return "BTreeMap::new()";
    case "ref":
      return `${snake(node.name)}()`;
    case "object":
    case "union":
    case "oneOf":
      return inline(path);
  }
}
