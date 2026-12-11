// Maps IR types to TypeScript types, decoders and example values.

import { needsWire, textResult, type Operation, type PrimitiveName, type ResponseHeader, type TypeNode } from "@sdkloom/ir";
import { quote } from "./naming.ts";

/** Discriminator value used for union variants the SDK does not know yet. */
export const UNKNOWN_VARIANT = "$unknown";

const TS_TYPE: Readonly<Record<PrimitiveName, string>> = {
  string: "string",
  secret: "string",
  datetime: "string",
  date: "string",
  uuid: "string",
  unknown: "unknown",
  decimal: "string",
  int: "number",
  int64: "bigint",
  number: "number",
  bool: "boolean",
  bytes: "Uint8Array",
  stream: "AsyncIterable<Uint8Array>",
  multipart: "MultipartForm",
};

const JSON_DECODER: Readonly<Partial<Record<PrimitiveName, string>>> = {
  string: "asString",
  secret: "asString",
  datetime: "asDateTime",
  date: "asDate",
  uuid: "asUuid",
  unknown: "asUnknown",
  bytes: "asBytes",
  decimal: "asDecimal",
  int: "asInteger",
  int64: "asInt64",
  number: "asNumber",
  bool: "asBoolean",
};

const EXAMPLE: Readonly<Partial<Record<PrimitiveName, string>>> = {
  string: quote("string"),
  secret: quote("secret"),
  datetime: quote("2026-01-01T00:00:00Z"),
  date: quote("2026-01-01"),
  uuid: quote("00000000-0000-4000-8000-000000000000"),
  unknown: "{}",
  bytes: "new Uint8Array()",
  decimal: quote("1.00"),
  int: "1",
  int64: "1n",
  number: "1.5",
  bool: "true",
};

function onlyAtTopLevel(name: string, path: string): never {
  throw new Error(`${path}: ${name} values are only supported as an operation body or result`);
}

function inline(path: string): never {
  throw new Error(`${path}: inline object and union types are not supported; use model() or union()`);
}

function wrap(type: string): string {
  return type.includes(" | ") ? `(${type})` : type;
}

export function tsType(node: TypeNode): string {
  switch (node.kind) {
    case "primitive":
      return TS_TYPE[node.name];
    case "enum":
      return [...node.values.map(quote), "(string & {})"].join(" | ");
    case "list":
      return `readonly ${wrap(tsType(node.item))}[]`;
    case "map":
      return `Readonly<Record<string, ${tsType(node.value)}>>`;
    case "ref":
      return node.name;
    case "object":
    case "union":
    case "oneOf":
      return inline("type");
  }
}

/** The decoder of a model field: an unknown field that is not nullable refuses null, which an unknown list item accepts. */
export function fieldDecoderExpr(node: TypeNode, path: string): string {
  return node.kind === "primitive" && node.name === "unknown" ? "asPresent" : decoderExpr(node, path);
}

/** A decoder expression `(value, path) => T` for a JSON value of this type. */
export function decoderExpr(node: TypeNode, path: string): string {
  switch (node.kind) {
    case "primitive":
      return JSON_DECODER[node.name] ?? onlyAtTopLevel(node.name, path);
    case "enum":
      return `(value: unknown, path: string) => asEnum(value, path, [${node.values.map(quote).join(", ")}])`;
    case "list":
      return `(value: unknown, path: string) => asArray(value, path, ${decoderExpr(node.item, path)})`;
    case "map":
      return `(value: unknown, path: string) => asMap(value, path, ${decoderExpr(node.value, path)})`;
    case "ref":
      return `decode${node.name}`;
    case "object":
    case "union":
    case "oneOf":
      return inline(path);
  }
}

/**
 * A function that turns a value of this type into the JSON it is sent as (fields sent under their wire names), or
 * undefined when the value already is its JSON. `wired` is wireTypes(ir).
 */
export function encoderFn(node: TypeNode, wired: ReadonlySet<string>): string | undefined {
  if (!needsWire(node, wired)) return undefined;
  switch (node.kind) {
    case "ref":
      return `encode${node.name}`;
    case "list":
      return `(items: ${tsType(node)}) => encodeArray(items, ${encoderFn(node.item, wired) ?? "(item) => item"})`;
    case "map":
      return `(entries: ${tsType(node)}) => encodeMap(entries, ${encoderFn(node.value, wired) ?? "(value) => value"})`;
    default:
      return undefined;
  }
}

/** A small, valid, deterministic example value. Lists and maps start empty. */
export function exampleExpr(node: TypeNode, path: string): string {
  switch (node.kind) {
    case "primitive":
      return EXAMPLE[node.name] ?? onlyAtTopLevel(node.name, path);
    case "enum":
      return quote(node.values[0] ?? "");
    case "list":
      return "[]";
    case "map":
      return "{}";
    case "ref":
      return `examples.${node.name}()`;
    case "object":
    case "union":
    case "oneOf":
      return inline(path);
  }
}

export type BodyKind = "json" | "form" | "bytes" | "stream" | "multipart";
export type ResultKind = "json" | "text" | "bytes" | "stream" | "events";

export function bodyKind(node: TypeNode | undefined): Exclude<BodyKind, "form"> | undefined {
  if (node === undefined) return undefined;
  if (node.kind === "primitive" && (node.name === "stream" || node.name === "bytes" || node.name === "multipart")) return node.name;
  return "json";
}

/** An event stream whose data stays text: no decoder, the data is a string. */
export function textEvents(node: TypeNode): boolean {
  return node.kind === "primitive" && node.name === "string";
}

/** What an operation's raw call resolves to: its result (undefined when it may be absent), or the stream of its events. */
export function operationResultType(operation: Operation): string {
  if (operation.events !== undefined) return `AsyncIterable<ServerSentEvent<${tsType(operation.events)}>>`;
  const type = resultType(operation.returns, operation.returnsNullable === true);
  return operation.returnsOptional === true ? `${type} | undefined` : type;
}

/** The name of the interface that holds an operation's typed response headers. */
export function headersName(operation: Operation): string {
  return `${operation.name.charAt(0).toUpperCase()}${operation.name.slice(1)}Headers`;
}

export function headerType(header: ResponseHeader): string {
  return tsType(header.type);
}

/** The kind of an operation's request body: a form is a model sent urlencoded. */
export function requestKind(operation: Operation): BodyKind | undefined {
  return operation.form === true ? "form" : bodyKind(operation.body);
}

/** What the kit reads a successful response as: events, text, or the kind of the returned type. */
export function resultKind(operation: Operation): ResultKind | undefined {
  if (operation.events !== undefined) return "events";
  if (textResult(operation)) return "text";
  return bodyKind(operation.returns) as ResultKind | undefined;
}

/** The header spec the kit reads a response header with. */
export function headerSpec(header: ResponseHeader): string {
  const type = header.type;
  const kind = type.kind === "enum" ? "enum" : type.kind === "primitive" && type.name === "secret" ? "string" : type.kind === "primitive" ? type.name : "string";
  return `{ name: ${quote(header.name)}, wire: ${quote(header.wire ?? header.name)}, type: ${quote(kind)}${header.optional ? ", optional: true" : ""}${type.kind === "enum" ? `, values: [${type.values.map(quote).join(", ")}]` : ""} }`;
}

/** TypeScript type of an operation result. */
export function resultType(node: TypeNode | undefined, nullable = false): string {
  if (node === undefined) return "undefined";
  return nullable ? `${tsType(node)} | null` : tsType(node);
}

/** The decoder of an operation's JSON result; a nullable result also accepts null (and an empty body, which reads as null). */
export function resultDecoder(operation: Operation, node: TypeNode): string {
  const decoder = decoderExpr(node, `operations.${operation.name}.returns`);
  return operation.returnsNullable === true ? `(value: unknown, path: string) => (value === null || value === undefined ? null : (${decoder})(value, path))` : decoder;
}

/** The encoder of a mock's JSON result, or undefined when the value already is its JSON. */
export function resultEncoder(operation: Operation, node: TypeNode, wired: ReadonlySet<string>): string | undefined {
  const encode = encoderFn(node, wired);
  if (encode === undefined || operation.returnsNullable !== true) return encode;
  return `(value: ${tsType(node)} | null) => (value === null ? null : (${encode})(value))`;
}

/** TypeScript type accepted as an operation body. */
export function bodyType(node: TypeNode): string {
  return node.kind === "primitive" && node.name === "stream" ? "Uint8Array | AsyncIterable<Uint8Array>" : tsType(node);
}
