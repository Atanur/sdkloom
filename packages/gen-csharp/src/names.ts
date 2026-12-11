// C# names, literals, doc comments and the IR → C# type mapping, decoders, encoders and examples.

import { createCodeWriter, splitLines, type CodeWriter } from "@sdkloom/codegen";
import { wireName, type Field, type Ir, type NamedType, type PrimitiveName, type TypeNode } from "@sdkloom/ir";
import { csharpString } from "@sdkloom/transpile";

export const csharp = (): CodeWriter => createCodeWriter({ indent: "    " });
export const str = csharpString;

const KEYWORDS = new Set([
  "abstract", "as", "base", "bool", "break", "byte", "case", "catch", "char", "checked", "class", "const", "continue", "decimal", "default",
  "delegate", "do", "double", "else", "enum", "event", "explicit", "extern", "false", "finally", "fixed", "float", "for", "foreach", "goto",
  "if", "implicit", "in", "int", "interface", "internal", "is", "lock", "long", "namespace", "new", "null", "object", "operator", "out",
  "override", "params", "private", "protected", "public", "readonly", "ref", "return", "sbyte", "sealed", "short", "sizeof", "stackalloc",
  "static", "string", "struct", "switch", "this", "throw", "true", "try", "typeof", "uint", "ulong", "unchecked", "unsafe", "ushort", "using",
  "virtual", "void", "volatile", "while",
]);

function words(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter((word) => word !== "");
}

/** payment-method → PaymentMethod, x-request-id → XRequestId. */
export function pascal(name: string): string {
  const result = words(name).map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join("");
  return /^[0-9]/.test(result) ? `N${result}` : result;
}

/** Names generated methods use for their own parameters and locals; a path parameter with one of them gets "Value". */
const LOCALS = new Set(["body", "parameters", "options", "cancellationToken", "named", "args", "response", "client", "op", "result", "plan", "value"]);

/** A path parameter's C# name: camelCase, never one of the generated method's own names. */
export function pathParamName(name: string): string {
  const result = camel(name);
  return LOCALS.has(result) ? `${result}Value` : result;
}

/** getPayment → getPayment, x-request-id → xRequestId; keywords get an @. */
export function camel(name: string): string {
  const result = pascal(name);
  const lower = result.charAt(0).toLowerCase() + result.slice(1);
  return KEYWORDS.has(lower) ? `@${lower}` : lower;
}

/** Names a model may not take: they would hide runtime, system or generated types the SDK uses. */
const TAKEN_TYPES = new Set([
  "Client", "Options", "RawClient", "Json", "JsonKind", "Js", "Decode", "Encode", "Maybe", "HttpRequest", "HttpResponse", "Context", "Next",
  "Middleware", "Task", "Exception", "Math", "String", "Object", "Array", "Func", "Action", "Url", "Call", "CallArgs", "CallOptions",
  "RawResult", "SdkException", "ApiException", "Examples", "Mock", "MockClient", "Middlewares", "Version", "State", "Events", "BodyKind",
  "ITransport", "IClock", "IToJson", "Dictionary", "KeyValuePair", "IReadOnlyList", "IReadOnlyDictionary", "Runtime", "Testing", "FakeClock",
  "SystemClock", "MockTransport", "MockRoute", "OperationMock", "RecordedEvent", "HttpClientTransport", "ClientRuntime", "OperationSpec",
  "ErrorFactory", "MiddlewareEntry", "EventListener", "SendOptions", "DecodeException", "TransportException", "OperationInfo", "SdkInfo",
  "ArgumentException", "Program", "BodyStreams", "ITracer", "ISpan", "SpanResult", "Traceparent", "Observe", "CallObserver",
  "RetryPolicy", "Retries", "Redirects", "IWallClock",
]);

/** The C# name of a model or union: PascalCase, with "Model" appended when it would hide another type. */
export function typeName(name: string): string {
  const result = pascal(name);
  return TAKEN_TYPES.has(result) ? `${result}Model` : result;
}

/** The interface every variant of a union implements, e.g. IPaymentMethod. */
export function unionInterface(name: string): string {
  return `I${typeName(name)}`;
}

/** /// <summary> doc comment lines, XML-escaped. */
export function doc(writer: CodeWriter, lines: readonly string[]): void {
  const text = lines
    .flatMap(splitLines)
    .filter((line, index, all) => line !== "" || index < all.length - 1)
    .map((line) => line.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"));
  if (text.length === 0) return;
  if (text.length === 1) {
    writer.line(`/// <summary>${text[0] ?? ""}</summary>`);
    return;
  }
  writer.line("/// <summary>");
  text.forEach((line) => writer.line(line === "" ? "///" : `/// ${line}`));
  writer.line("/// </summary>");
}

export function namedType(ir: Ir, name: string): NamedType {
  const found = ir.types.find((named) => named.name === name);
  if (found === undefined) throw new Error(`unknown type ${name}`);
  return found;
}

const isUnion = (ir: Ir, name: string): boolean => namedType(ir, name).type.kind === "union";

const CS_TYPE: Readonly<Record<PrimitiveName, string>> = {
  string: "string",
  secret: "string",
  datetime: "string",
  date: "string",
  uuid: "string",
  unknown: "Json",
  decimal: "decimal",
  int: "long",
  int64: "long",
  number: "double",
  bool: "bool",
  bytes: "byte[]",
  stream: "System.IO.Stream",
  multipart: "MultipartForm",
};

function inline(path: string): never {
  throw new Error(`${path}: inline object and union types are not supported; use model() or union()`);
}

export function csType(ir: Ir, node: TypeNode): string {
  switch (node.kind) {
    case "primitive":
      return CS_TYPE[node.name];
    case "enum":
      return "string";
    case "list":
      return `IReadOnlyList<${csType(ir, node.item)}>`;
    case "map":
      return `IReadOnlyDictionary<string, ${csType(ir, node.value)}>`;
    case "ref":
      return isUnion(ir, node.name) ? unionInterface(node.name) : typeName(node.name);
    case "object":
    case "union":
    case "oneOf":
      return inline("type");
  }
}

/** long, double, bool and decimal: nullable as T?, read with .Value. */
export function isValueType(node: TypeNode): boolean {
  return node.kind === "primitive" && ["int", "int64", "number", "bool", "decimal"].includes(node.name);
}

type Presence = Pick<Field, "type" | "optional" | "nullable">;

/** A field's type: optional or nullable is T?; both is Maybe<T?>, which tells absent from null. */
export function fieldType(ir: Ir, item: Presence): string {
  const base = csType(ir, item.type);
  if (item.optional && item.nullable) return `Maybe<${base}?>`;
  return item.optional || item.nullable ? `${base}?` : base;
}

/** What a property starts as, so a non-nullable reference is never null. */
export function initializer(ir: Ir, item: Presence): string {
  if (item.optional || item.nullable || isValueType(item.type)) return "";
  const node = item.type;
  if (node.kind === "list") return ` = Array.Empty<${csType(ir, node.item)}>();`;
  if (node.kind === "map") return ` = new Dictionary<string, ${csType(ir, node.value)}>();`;
  if (node.kind === "primitive" && node.name === "bytes") return " = Array.Empty<byte>();";
  if (node.kind === "primitive" && node.name === "stream") return " = System.IO.Stream.Null;";
  if (node.kind === "primitive" && node.name === "unknown") return " = Json.Null;";
  if (node.kind === "primitive" || node.kind === "enum") return ' = "";';
  return " = null!;";
}

const DECODER: Readonly<Partial<Record<PrimitiveName, string>>> = {
  string: "Decode.String",
  secret: "Decode.String",
  datetime: "Decode.DateTimeString",
  date: "Decode.DateString",
  uuid: "Decode.UuidString",
  bytes: "Decode.Bytes",
  unknown: "Decode.Unknown",
  decimal: "Decode.Decimal",
  int: "Decode.Integer",
  int64: "Decode.Integer",
  number: "Decode.Number",
  bool: "Decode.Boolean",
};

function only(name: string, path: string): never {
  throw new Error(`${path}: ${name} values are only supported as an operation body or result`);
}

/** A decoder: a method group or lambda usable as Func<Json, string, T>. */
export function decoder(ir: Ir, node: TypeNode, path: string): string {
  switch (node.kind) {
    case "primitive":
      return DECODER[node.name] ?? only(node.name, path);
    case "enum":
      return `(v, p) => Decode.Enum(v, p, ${node.values.map(str).join(", ")})`;
    case "list":
      return `(v, p) => Decode.List(v, p, ${decoder(ir, node.item, path)})`;
    case "map":
      return `(v, p) => Decode.Map(v, p, ${decoder(ir, node.value, path)})`;
    case "ref":
      return `${typeName(node.name)}.FromJson`;
    case "object":
    case "union":
    case "oneOf":
      return inline(path);
  }
}

/** The decoder with null handled for a nullable value. */
export function nullableDecoder(ir: Ir, node: TypeNode, path: string): string {
  return `Decode.${isValueType(node) ? "NullableValue" : "NullableRef"}<${csType(ir, node)}>(${decoder(ir, node, path)})`;
}

/** Calls a decoder on a value: method groups directly, lambdas through a Func. */
export function decode(ir: Ir, node: TypeNode, path: string, value: string, at: string): string {
  const fn = decoder(ir, node, path);
  return fn.includes("=>") ? `((Func<Json, string, ${csType(ir, node)}>)(${fn}))(${value}, ${at})` : `${fn}(${value}, ${at})`;
}

/** Reads a nullable result: JSON null (or an empty body) is null, anything else is read by the type's decoder. */
export function decodeNullable(ir: Ir, node: TypeNode, path: string, value: string, at: string): string {
  return `${nullableDecoder(ir, node, path)}(${value}, ${at})`;
}

const isUnknown = (node: TypeNode): boolean => node.kind === "primitive" && node.name === "unknown";

/** Reads one model field from the object `json` at `path`. */
export function fieldDecoder(ir: Ir, item: Field, path: string): string {
  const at = `types.${path}`;
  const name = str(wireName(item));
  const value = isValueType(item.type);
  if (item.optional && item.nullable) return `Decode.Optional(json, ${name}, path, ${nullableDecoder(ir, item.type, at)})`;
  if (item.optional) return `Decode.${value ? "OptionalValue" : "OptionalRef"}(json, ${name}, path, ${decoder(ir, item.type, at)})`;
  if (item.nullable) return `Decode.Required(json, ${name}, path, ${nullableDecoder(ir, item.type, at)})`;
  return `Decode.Required(json, ${name}, path, ${isUnknown(item.type) ? "Decode.UnknownNotNull" : decoder(ir, item.type, at)})`;
}

/** The JSON form of a present (non-null) value. */
export function encoder(ir: Ir, node: TypeNode, value: string, depth = 0): string {
  const item = `item${depth}`;
  switch (node.kind) {
    case "primitive":
      if (node.name === "int" || node.name === "int64") return `Json.Int(${value})`;
      if (node.name === "number") return `Json.Float(${value})`;
      if (node.name === "bool") return `Json.Bool(${value})`;
      if (node.name === "decimal") return `Encode.Decimal(${value})`;
      if (node.name === "bytes") return `Encode.Bytes(${value})`;
      if (node.name === "unknown") return value;
      return `Json.Str(${value})`;
    case "enum":
      return `Json.Str(${value})`;
    case "list":
      return `Encode.List(${value}, ${item} => ${encoder(ir, node.item, item, depth + 1)})`;
    case "map":
      return `Encode.Map(${value}, ${item} => ${encoder(ir, node.value, item, depth + 1)})`;
    case "ref":
      return isUnion(ir, node.name) ? `${typeName(node.name)}.ToJson(${value})` : `${value}.ToJson()`;
    case "object":
    case "union":
    case "oneOf":
      return inline("type");
  }
}

/** The JSON form of a value that may be null: null is JSON null. */
export function nullableEncoder(ir: Ir, node: TypeNode, value: string): string {
  return isValueType(node) ? `(${value}.HasValue ? ${encoder(ir, node, `${value}.Value`)} : Json.Null)` : `(${value} == null ? Json.Null : ${encoder(ir, node, value)})`;
}

/** A model field for Encode.Object: null leaves an absent optional field out. */
export function fieldEncoder(ir: Ir, item: Presence, value: string): string {
  if (item.optional && item.nullable) return `(${value}.IsSet ? ${nullableEncoder(ir, item.type, `${value}.Value`)} : null)`;
  if (item.optional) return `(${value} == null ? null : ${encoder(ir, item.type, isValueType(item.type) ? `${value}.Value` : value)})`;
  if (item.nullable) return nullableEncoder(ir, item.type, value);
  return encoder(ir, item.type, value);
}

/** A parameter or config value as Json; an absent optional one is null. */
export function paramEncoder(ir: Ir, item: Pick<Field, "type" | "optional">, value: string): string {
  return item.optional ? nullableEncoder(ir, item.type, value) : encoder(ir, item.type, value);
}

const EXAMPLE: Readonly<Partial<Record<PrimitiveName, string>>> = {
  string: str("string"),
  secret: str("secret"),
  datetime: str("2026-01-01T00:00:00Z"),
  date: str("2026-01-01"),
  uuid: str("00000000-0000-4000-8000-000000000000"),
  unknown: "Json.Null",
  bytes: "Array.Empty<byte>()",
  decimal: "1.00m",
  int: "1L",
  int64: "1L",
  number: "1.5",
  bool: "true",
};

/** A small valid example value; `qualify` names generated types from outside their namespace. */
export function example(ir: Ir, node: TypeNode, path: string, qualify: (type: string) => string): string {
  switch (node.kind) {
    case "primitive":
      return EXAMPLE[node.name] ?? only(node.name, path);
    case "enum":
      return str(node.values[0] ?? "");
    case "list":
      return `Array.Empty<${qualify(csType(ir, node.item))}>()`;
    case "map":
      return `new Dictionary<string, ${qualify(csType(ir, node.value))}>()`;
    case "ref":
      return `${typeName(node.name)}()`;
    case "object":
    case "union":
    case "oneOf":
      return inline(path);
  }
}

/** Whether an example of the type is finite: required, non-null fields are followed, lists and maps are empty. */
function finiteExample(ir: Ir, node: TypeNode, stack: readonly string[]): boolean {
  if (node.kind !== "ref") return true;
  if (stack.includes(node.name)) return false;
  const next = [...stack, node.name];
  const type = namedType(ir, node.name).type;
  if (type.kind === "object") return type.fields.every((field) => field.optional || field.nullable || finiteExample(ir, field.type, next));
  if (type.kind === "union") return type.variants.some((variant) => finiteExample(ir, { kind: "ref", name: variant.type }, next));
  if (type.kind === "oneOf") return type.variants.some((variant) => finiteExample(ir, variant, next));
  return true;
}

/** The first variant of a oneOf whose example is finite (a recursive type's example must not call itself forever), else the first. */
export function exampleVariant<T extends TypeNode>(ir: Ir, owner: string, variants: readonly T[]): T | undefined {
  return variants.find((variant) => finiteExample(ir, variant, [owner])) ?? variants[0];
}

/** Prefixes every generated type name in a piece of code with global::<namespace>. */
export function qualifier(ir: Ir, namespace: string): (code: string) => string {
  const names = [...new Set(ir.types.flatMap((named) => (named.type.kind === "union" ? [typeName(named.name), unionInterface(named.name), `Unknown${typeName(named.name)}`] : [typeName(named.name)])))];
  const extra = ["Client", "Options"];
  const pattern = new RegExp(`(?<![.\\w"])(${[...names, ...extra].sort((a, b) => b.length - a.length).join("|")})\\b`, "g");
  return names.length === 0 ? (code) => code.replace(/(?<![.\w"])(Client|Options)\b/g, `global::${namespace}.$1`) : (code) => code.replace(pattern, `global::${namespace}.$1`);
}
