// Java names, literals, Javadoc and the IR → Java type, decoder and encoder mapping.

import { createCodeWriter, splitLines, type CodeWriter } from "@sdkloom/codegen";
import type { Ir, PrimitiveName, TypeNode } from "@sdkloom/ir";

const KEYWORDS = new Set([
  "abstract", "assert", "boolean", "break", "byte", "case", "catch", "char", "class", "const", "continue", "default", "do", "double", "else", "enum",
  "extends", "final", "finally", "float", "for", "goto", "if", "implements", "import", "instanceof", "int", "interface", "long", "native", "new",
  "package", "private", "protected", "public", "return", "short", "static", "strictfp", "super", "switch", "synchronized", "this", "throw",
  "throws", "transient", "try", "void", "volatile", "while", "true", "false", "null", "var", "record", "yield",
]);

export const java = (): CodeWriter => createCodeWriter({ indent: "    " });

/** x-request-id → xRequestId, created-at → createdAt, class → class_ */
export function camel(name: string): string {
  const parts = name.split(/[^A-Za-z0-9]+/).filter((part) => part !== "");
  const joined = parts.map((part, index) => (index === 0 ? part.charAt(0).toLowerCase() + part.slice(1) : part.charAt(0).toUpperCase() + part.slice(1))).join("");
  const safe = /^[0-9]/.test(joined) ? `_${joined}` : joined;
  return KEYWORDS.has(safe) ? `${safe}_` : safe;
}

/** getOrder → GetOrder */
export function pascal(name: string): string {
  const value = camel(name).replace(/_$/, "");
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/** A Java string literal. JSON string syntax is valid Java except for U+0085/U+2028/9, which JSON.stringify leaves raw. */
export function str(text: string): string {
  return JSON.stringify(text).replaceAll("\u0085", "\\u0085").replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");
}

/** Writes a Javadoc comment; `tags` are block tags such as "@deprecated Use x." and are HTML-escaped but keep their @. */
export function javadoc(writer: CodeWriter, lines: readonly string[], tags: readonly string[] = []): void {
  const html = (line: string): string => line.replaceAll("&", "&amp;").replaceAll("\\", "&#92;").replaceAll("*/", "*&#47;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const escape = (line: string): string => html(line).replaceAll("@", "{@literal @}");
  const text = [
    ...lines.flatMap(splitLines).filter((line, index, all) => line !== "" || (index > 0 && index < all.length - 1)).map(escape),
    ...tags.flatMap(splitLines).map(html),
  ];
  if (text.length === 0) return;
  if (text.length === 1) {
    writer.line(`/** ${text[0]} */`);
    return;
  }
  writer.line("/**");
  text.forEach((line) => writer.line(line === "" ? " *" : ` * ${line}`));
  writer.line(" */");
}

const JAVA_TYPE: Readonly<Record<PrimitiveName, string>> = {
  string: "String",
  secret: "String",
  datetime: "String",
  date: "String",
  uuid: "String",
  unknown: "Object",
  decimal: "BigDecimal",
  int: "Long",
  int64: "Long",
  number: "Double",
  bool: "Boolean",
  bytes: "byte[]",
  stream: "InputStream",
  multipart: "MultipartForm",
};

const DECODER: Readonly<Partial<Record<PrimitiveName, string>>> = {
  string: "Decode.STRING",
  secret: "Decode.STRING",
  datetime: "Decode.DATETIME",
  date: "Decode.DATE",
  uuid: "Decode.UUID",
  unknown: "Decode.ANY",
  bytes: "Decode.BYTES",
  decimal: "Decode.DECIMAL",
  int: "Decode.INTEGER",
  int64: "Decode.INTEGER",
  number: "Decode.NUMBER",
  bool: "Decode.BOOLEAN",
};

const EXAMPLE: Readonly<Partial<Record<PrimitiveName, string>>> = {
  string: str("string"),
  secret: str("secret"),
  datetime: str("2026-01-01T00:00:00Z"),
  date: str("2026-01-01"),
  uuid: str("00000000-0000-4000-8000-000000000000"),
  unknown: "Collections.emptyMap()",
  bytes: "new byte[0]",
  decimal: 'new BigDecimal("1.00")',
  int: "1L",
  int64: "1L",
  number: "1.5",
  bool: "true",
};

function only(name: string, path: string): never {
  throw new Error(`${path}: ${name} values are only supported as an operation body or result`);
}

function inline(path: string): never {
  throw new Error(`${path}: inline object and union types are not supported; use model() or union()`);
}

export function kindOf(ir: Ir, name: string): "object" | "union" | "oneOf" | "other" {
  const found = ir.types.find((named) => named.name === name);
  if (found === undefined) throw new Error(`unknown type ${name}`);
  return found.type.kind === "object" || found.type.kind === "union" || found.type.kind === "oneOf" ? found.type.kind : "other";
}

export function javaType(node: TypeNode, path: string): string {
  switch (node.kind) {
    case "primitive":
      return JAVA_TYPE[node.name];
    case "enum":
      return "String";
    case "list":
      return `List<${javaType(node.item, path)}>`;
    case "map":
      return `Map<String, ${javaType(node.value, path)}>`;
    case "ref":
      return node.name;
    case "object":
    case "union":
    case "oneOf":
      return inline(path);
  }
}

export function decoder(ir: Ir, node: TypeNode, path: string): string {
  switch (node.kind) {
    case "primitive":
      return DECODER[node.name] ?? only(node.name, path);
    case "enum":
      return `Decode.enumOf(${node.values.map(str).join(", ")})`;
    case "list":
      return `Decode.listOf(${decoder(ir, node.item, path)})`;
    case "map":
      return `Decode.mapOf(${decoder(ir, node.value, path)})`;
    case "ref":
      kindOf(ir, node.name);
      return `${node.name}::fromJson`;
    case "object":
    case "union":
    case "oneOf":
      return inline(path);
  }
}

/** The decoder of a nullable result: null (JSON null or an empty body) stays null, anything else is read by `decoder`. */
export function nullableDecoder(ir: Ir, node: TypeNode, path: string): string {
  const read = decoder(ir, node, path);
  const reference = /^([\w.]+)::(\w+)$/.exec(read);
  const call = reference === null ? `${read}.decode(value, path)` : `${reference[1] ?? ""}.${reference[2] ?? ""}(value, path)`;
  return `(value, path) -> value == null ? null : ${call}`;
}

/** Expression turning a non-null Java value into its JSON tree; decimals become strings, unions add their tag. */
export function encoder(ir: Ir, node: TypeNode, expr: string, depth = 0): string {
  const item = `item${depth}`;
  switch (node.kind) {
    case "primitive":
      if (node.name === "bytes") return `Decode.base64(${expr})`;
      return node.name === "decimal" ? `${expr}.toPlainString()` : expr;
    case "list": {
      const inner = encoder(ir, node.item, item, depth + 1);
      return inner === item ? expr : `${expr}.stream().map((${item}) -> ${item} == null ? null : ${inner}).collect(Collectors.toList())`;
    }
    case "map": {
      const inner = encoder(ir, node.value, item, depth + 1);
      if (inner === item) return expr;
      const map = `map${depth}`;
      const value = `${item}.getValue()`;
      return `${expr}.entrySet().stream().collect(LinkedHashMap<String, Object>::new, (${map}, ${item}) -> ${map}.put(${item}.getKey(), ${value} == null ? null : ${encoder(ir, node.value, value, depth + 1)}), Map::putAll)`;
    }
    case "ref":
      return kindOf(ir, node.name) === "union" ? `${node.name}.encode(${expr})` : expr;
    default:
      return expr;
  }
}

/**
 * A Java expression that turns a value given to a mock (a model, a list or map of them, or raw JSON) into its JSON tree,
 * adding union tags; returns undefined when the JSON writer needs no help.
 */
export function wire(ir: Ir, node: TypeNode, expr: string, depth = 0): string | undefined {
  const item = `item${depth}`;
  if (node.kind === "ref" && kindOf(ir, node.name) === "union") return `(${expr} instanceof ${node.name} ? ${node.name}.encode((${node.name}) ${expr}) : ${expr})`;
  if (node.kind === "list") {
    const inner = wire(ir, node.item, item, depth + 1);
    return inner === undefined ? undefined : `(${expr} instanceof List ? ((List<?>) ${expr}).stream().map((${item}) -> ${inner}).collect(Collectors.toList()) : ${expr})`;
  }
  if (node.kind === "map") {
    const inner = wire(ir, node.value, `${item}.getValue()`, depth + 1);
    const map = `map${depth}`;
    return inner === undefined
      ? undefined
      : `(${expr} instanceof Map ? ((Map<?, ?>) ${expr}).entrySet().stream().collect(LinkedHashMap<Object, Object>::new, (${map}, ${item}) -> ${map}.put(${item}.getKey(), ${inner}), Map::putAll) : ${expr})`;
  }
  return undefined;
}

export function example(ir: Ir, node: TypeNode, path: string): string {
  switch (node.kind) {
    case "primitive":
      return EXAMPLE[node.name] ?? only(node.name, path);
    case "enum":
      return str(node.values[0] ?? "");
    case "list":
      return "Collections.emptyList()";
    case "map":
      return "Collections.emptyMap()";
    case "ref":
      return kindOf(ir, node.name) === "object" ? `${camel(node.name)}().build()` : `${camel(node.name)}()`;
    case "object":
    case "union":
    case "oneOf":
      return inline(path);
  }
}
