// Python names, literals, comments and the IR → Python type mapping.

import { splitLines, type CodeWriter } from "@sdkloom/codegen";
import { isRecursive, type Ir, type NamedType, type Operation, type PrimitiveName, type TypeNode } from "@sdkloom/ir";

const KEYWORDS = new Set([
  "False", "None", "True", "and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del", "elif", "else", "except",
  "finally", "for", "from", "global", "if", "import", "in", "is", "lambda", "nonlocal", "not", "or", "pass", "raise", "return", "try",
  "while", "with", "yield",
]);

/** getOrder → get_order, x-request-id → x_request_id, class → class_ */
export function snake(name: string): string {
  const base = name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
  const safe = /^[0-9]/.test(base) ? `_${base}` : base;
  return KEYWORDS.has(safe) ? `${safe}_` : safe;
}

/** A Python string literal (JSON string syntax is valid Python), with Unicode line terminators escaped. */
export function str(text: string): string {
  return JSON.stringify(text).replaceAll("\u0085", "\\u0085").replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");
}

export function comment(writer: CodeWriter, lines: readonly string[]): void {
  lines.flatMap(splitLines).forEach((line) => writer.line(line === "" ? "#" : `# ${line}`));
}

export function docstring(writer: CodeWriter, lines: readonly string[]): void {
  const text = lines.flatMap(splitLines).filter((line, index, all) => line !== "" || index < all.length - 1).map((line) => line.replaceAll("\\", "\\\\").replaceAll('"', '\\"'));
  if (text.length === 0) return;
  if (text.length === 1) {
    writer.line(`"""${text[0]}"""`);
    return;
  }
  writer.line(`"""${text[0]}`);
  text.slice(1).forEach((line) => writer.line(line));
  writer.line('"""');
}

const PY_TYPE: Readonly<Record<PrimitiveName, string>> = {
  string: "str",
  secret: "str",
  datetime: "str",
  date: "str",
  uuid: "str",
  unknown: "Any",
  decimal: "Decimal",
  int: "int",
  int64: "int",
  number: "float",
  bool: "bool",
  bytes: "bytes",
  stream: "Iterable[bytes]",
  multipart: "MultipartForm",
};

const DECODER: Readonly<Partial<Record<PrimitiveName, string>>> = {
  string: "as_string",
  secret: "as_string",
  datetime: "as_datetime",
  date: "as_date",
  uuid: "as_uuid",
  unknown: "as_unknown",
  bytes: "as_bytes",
  decimal: "as_decimal",
  int: "as_integer",
  int64: "as_integer",
  number: "as_number",
  bool: "as_boolean",
};

const EXAMPLE: Readonly<Partial<Record<PrimitiveName, string>>> = {
  string: str("string"),
  secret: str("secret"),
  datetime: str("2026-01-01T00:00:00Z"),
  date: str("2026-01-01"),
  uuid: str("00000000-0000-4000-8000-000000000000"),
  unknown: "{}",
  bytes: 'b""',
  decimal: 'Decimal("1.00")',
  int: "1",
  int64: "1",
  number: "1.5",
  bool: "True",
};

function only(name: string, path: string): never {
  throw new Error(`${path}: ${name} values are only supported as an operation body or result`);
}

function inline(path: string): never {
  throw new Error(`${path}: inline object and union types are not supported; use model() or union()`);
}

export function namedKind(ir: Ir, name: string): NamedType["type"]["kind"] {
  const found = ir.types.find((named) => named.name === name);
  if (found === undefined) throw new Error(`unknown type ${name}`);
  return found.type.kind;
}

/** Unions and oneOfs are read and written by functions (decode_x, encode_x); models by their own methods. */
export function hasFunctions(ir: Ir, name: string): boolean {
  const kind = namedKind(ir, name);
  return kind === "union" || kind === "oneOf";
}

export function pyType(node: TypeNode): string {
  switch (node.kind) {
    case "primitive":
      return PY_TYPE[node.name];
    case "enum":
      return "str";
    case "list":
      return `List[${pyType(node.item)}]`;
    case "map":
      return `Dict[str, ${pyType(node.value)}]`;
    case "ref":
      return node.name;
    case "object":
    case "union":
    case "oneOf":
      return inline("type");
  }
}

export function decoder(ir: Ir, node: TypeNode, path: string): string {
  switch (node.kind) {
    case "primitive":
      return DECODER[node.name] ?? only(node.name, path);
    case "enum":
      return `lambda value, path: as_enum(value, path, (${node.values.map(str).join(", ")},))`;
    case "list":
      return `lambda value, path: as_list(value, path, ${decoder(ir, node.item, path)})`;
    case "map":
      return `lambda value, path: as_map(value, path, ${decoder(ir, node.value, path)})`;
    case "ref":
      return hasFunctions(ir, node.name) ? `decode_${snake(node.name)}` : `${node.name}.from_json`;
    case "object":
    case "union":
    case "oneOf":
      return inline(path);
  }
}

/** The decoder of an operation's JSON result; a nullable result also reads null (JSON null or an empty body) as None. */
export function resultDecoder(ir: Ir, operation: Operation, node: TypeNode): string {
  const decode = decoder(ir, node, `operations.${operation.name}.returns`);
  return operation.returnsNullable === true ? `lambda value, path: None if value is None else (${decode})(value, path)` : decode;
}

/** The expression turning a mock's result value into its JSON; None passes through for a nullable result. */
export function resultEncoder(ir: Ir, operation: Operation, node: TypeNode, expr: string): string {
  const encoded = encoder(ir, node, expr);
  return operation.returnsNullable === true && encoded !== expr ? `(None if ${expr} is None else ${encoded})` : encoded;
}

/** Whether a oneOf has a variant that needs encoding (a union, or a list or map of them): otherwise it is its JSON. */
export function oneOfEncodes(ir: Ir, name: string): boolean {
  const found = ir.types.find((named) => named.name === name);
  if (found?.type.kind !== "oneOf") return false;
  return found.type.variants.some((variant) => encoder(ir, variant, "item") !== "item");
}

/** Expression that turns a field value into JSON-ready data; only unions need help (they add their tag). */
export function encoder(ir: Ir, node: TypeNode, expr: string): string {
  if (node.kind === "ref" && namedKind(ir, node.name) === "oneOf" && !oneOfEncodes(ir, node.name)) return expr;
  switch (node.kind) {
    case "list": {
      const item = encoder(ir, node.item, "item");
      return item === "item" ? expr : `[None if item is None else ${item} for item in ${expr}]`;
    }
    case "map": {
      const item = encoder(ir, node.value, "item");
      return item === "item" ? expr : `{key: None if item is None else ${item} for key, item in ${expr}.items()}`;
    }
    case "ref":
      return hasFunctions(ir, node.name) ? `encode_${snake(node.name)}(${expr})` : expr;
    case "primitive":
      return node.name === "bytes" ? `encode_bytes(${expr})` : expr;
    default:
      return expr;
  }
}

export function example(node: TypeNode, path: string): string {
  switch (node.kind) {
    case "primitive":
      return EXAMPLE[node.name] ?? only(node.name, path);
    case "enum":
      return str(node.values[0] ?? "");
    case "list":
      return "[]";
    case "map":
      return "{}";
    case "ref":
      return `self.${node.name}()`;
    case "object":
    case "union":
    case "oneOf":
      return inline(path);
  }
}

/** The variant an example uses: the first that does not lead back into a cycle, so building the example ends. */
export function exampleVariant<T extends TypeNode | { readonly type: string }>(ir: Ir, variants: readonly T[]): T | undefined {
  const named = (variant: T): string | undefined => ("kind" in variant ? (variant.kind === "ref" ? variant.name : undefined) : variant.type);
  return variants.find((variant) => {
    const name = named(variant);
    return name === undefined || !isRecursive(ir, name);
  }) ?? variants[0];
}
