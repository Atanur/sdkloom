// Translates parsed test cases to Python unittest and Java (the kit's @Test runner), typed by the IR.

import type { Ir, NamedType, Operation, TypeNode } from "@sdkloom/ir";
import { TranspileError } from "../errors.ts";
import type { ObjectEntry, TestFile, TExpr, TStmt } from "./ast.ts";

export type TestTarget = { readonly language: "python"; readonly module: string } | { readonly language: "java"; readonly javaPackage: string };

export interface TranslatedTests {
  /** File name relative to the output directory, e.g. "test_payments.py" or "transpiled/PaymentsTsTest.java". */
  readonly path: string;
  readonly code: string;
  /** Java only: the test class name. */
  readonly className?: string;
  readonly translated: readonly string[];
  readonly skipped: readonly { readonly name: string; readonly reason: string }[];
}

type TV =
  | { readonly k: "client" | "rawClient" | "mock" | "calls" | "request" | "clock" | "events" | "event" | "examples" | "response" | "assert" }
  | { readonly k: "clientOp"; readonly op: Operation; readonly raw: boolean }
  | { readonly k: "opMock"; readonly op: Operation }
  | { readonly k: "method"; readonly name: string; readonly on: TV }
  | { readonly k: "example"; readonly type: NamedType }
  | { readonly k: "raw"; readonly op: Operation }
  | { readonly k: "value"; readonly type: TypeNode | undefined }
  | { readonly k: "number"; readonly java: "long" | "int" | "double" }
  | { readonly k: "string" | "boolean" | "null" | "literal" }
  | { readonly k: "errorClass"; readonly python: string; readonly java: string }
  | { readonly k: "error"; readonly java: string }
  | { readonly k: "bytes" | "json" | "textEncoder" | "textDecoder" };

interface Out {
  readonly code: string;
  readonly tv: TV;
}

// The generated SDKs add "_" to names that are keywords (`from` → `from_`, `class` → `class_`); tests use the same
// names. These sets match packages/gen-python/src/names.ts and packages/gen-java/src/names.ts.
const PYTHON_KEYWORDS = new Set([
  "False", "None", "True", "and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del", "elif", "else", "except",
  "finally", "for", "from", "global", "if", "import", "in", "is", "lambda", "nonlocal", "not", "or", "pass", "raise", "return", "try",
  "while", "with", "yield",
]);
const JAVA_KEYWORDS = new Set([
  "abstract", "assert", "boolean", "break", "byte", "case", "catch", "char", "class", "const", "continue", "default", "do", "double", "else", "enum",
  "extends", "final", "finally", "float", "for", "goto", "if", "implements", "import", "instanceof", "int", "interface", "long", "native", "new",
  "package", "private", "protected", "public", "return", "short", "static", "strictfp", "super", "switch", "synchronized", "this", "throw",
  "throws", "transient", "try", "void", "volatile", "while", "true", "false", "null", "var", "record", "yield",
]);

const snake = (name: string): string => {
  const base = name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").toLowerCase();
  return PYTHON_KEYWORDS.has(base) ? `${base}_` : base;
};
const camel = (name: string): string => {
  const parts = name.split(/[^A-Za-z0-9]+/).filter((part) => part !== "");
  const joined = parts.map((part, index) => (index === 0 ? part.charAt(0).toLowerCase() + part.slice(1) : part.charAt(0).toUpperCase() + part.slice(1))).join("");
  return JAVA_KEYWORDS.has(joined) ? `${joined}_` : joined;
};
const pascal = (name: string): string => {
  const value = camel(name).replace(/_$/, "");
  return value.charAt(0).toUpperCase() + value.slice(1);
};
const tsErrorClass = (name: string): string => (name.endsWith("Error") ? name : `${name}Error`);
const javaException = (name: string): string => `${name.replace(/(Error|Exception)$/, "")}Exception`;

class Translator {
  private vars = new Map<string, Out>();
  private readonly ir: Ir;
  private readonly file: TestFile;
  private readonly py: boolean;

  constructor(ir: Ir, file: TestFile, target: TestTarget) {
    this.ir = ir;
    this.file = file;
    this.py = target.language === "python";
  }

  fail(line: number, message: string, rule = "SL-S003"): never {
    throw new TranspileError(this.file.file, line, message, rule);
  }

  private named(name: string): NamedType | undefined {
    return this.ir.types.find((candidate) => candidate.name === name);
  }

  // ---- literals and coercion

  /** Keyed entries of an object literal; spread is only allowed where plain JSON is built. */
  private keyed(expr: Extract<TExpr, { kind: "object" }>): { readonly key: string; readonly value: TExpr }[] {
    return expr.entries.map((entry: ObjectEntry) => ("spread" in entry ? this.fail(expr.line, "spread is only supported in JSON values (returns, deepEqual)") : entry));
  }

  private isJson(expr: TExpr): boolean {
    if (expr.kind === "name") {
      const constant = this.file.constants.get(expr.name);
      return constant !== undefined && !this.vars.has(expr.name) && this.isJson(constant);
    }
    if (expr.kind === "unary") return expr.op === "-" && expr.value.kind === "number";
    if (expr.kind === "object") return expr.entries.every((entry) => !("spread" in entry) && this.isJson(entry.value));
    if (expr.kind === "array") return expr.items.every((item) => this.isJson(item));
    return expr.kind === "number" || expr.kind === "string" || expr.kind === "boolean" || expr.kind === "null";
  }

  private jsonValue(expr: TExpr): unknown {
    switch (expr.kind) {
      case "name":
        return this.jsonValue(this.file.constants.get(expr.name) ?? expr);
      case "unary":
        return -Number(this.jsonValue(expr.value));
      case "number":
        return expr.value;
      case "string":
        return expr.value;
      case "boolean":
        return expr.value;
      case "null":
        return null;
      case "object":
        return Object.fromEntries(this.keyed(expr).map((entry) => [entry.key, this.jsonValue(entry.value)]));
      case "array":
        return expr.items.map((item) => this.jsonValue(item));
      default:
        return this.fail(expr.line, "not a JSON literal");
    }
  }

  private pyJson(value: unknown): string {
    if (value === null) return "None";
    if (typeof value === "boolean") return value ? "True" : "False";
    if (typeof value === "number") return Number.isInteger(value) ? String(value) : String(value);
    if (typeof value === "string") return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map((item) => this.pyJson(item)).join(", ")}]`;
    return `{${Object.entries(value as object).map(([key, item]) => `${JSON.stringify(key)}: ${this.pyJson(item)}`).join(", ")}}`;
  }

  /** A JSON value as plain data in the target: Python literals, or Json.parse("…") in Java. */
  private rawJson(source: TExpr): string {
    const expr = this.literal(source);
    if (expr.kind === "object" && expr.entries.some((entry) => "spread" in entry)) {
      if (this.py) {
        return `{${expr.entries.map((entry) => ("spread" in entry ? `**${this.rawJson(entry.spread)}` : `${JSON.stringify(entry.key)}: ${this.rawJson(entry.value)}`)).join(", ")}}`;
      }
      return expr.entries.reduce(
        (acc, entry) => ("spread" in entry ? `spreadAll(${acc}, ${this.rawJson(entry.spread)})` : `spread(${acc}, ${JSON.stringify(entry.key)}, ${this.rawJson(entry.value)})`),
        "Map.of()",
      );
    }
    if (this.isJson(expr)) {
      const value = this.jsonValue(expr);
      return this.py ? this.pyJson(value) : `Json.parse(${JSON.stringify(JSON.stringify(value))})`;
    }
    if (expr.kind === "object") {
      const entries = this.keyed(expr);
      if (this.py) return `{${entries.map((entry) => `${JSON.stringify(entry.key)}: ${this.rawJson(entry.value)}`).join(", ")}}`;
      return entries.reduce((acc, entry) => `spread(${acc}, ${JSON.stringify(entry.key)}, ${this.rawJson(entry.value)})`, "Map.of()");
    }
    if (expr.kind === "array") {
      const items = expr.items.map((item) => this.rawJson(item));
      return this.py ? `[${items.join(", ")}]` : `java.util.Arrays.asList(${items.join(", ")})`;
    }
    const out = this.expr(expr);
    return this.py ? `_plain(${out.code})` : `plain(${out.code})`;
  }

  private literal(expr: TExpr): TExpr {
    return expr.kind === "name" && !this.vars.has(expr.name) && this.file.constants.has(expr.name) ? (this.file.constants.get(expr.name) ?? expr) : expr;
  }

  /** The expression as a value of an IR type: object literals become typed models, decimals Decimal/BigDecimal. */
  coerce(source: TExpr, type: TypeNode): string {
    const expr = this.literal(source);
    if (expr.kind === "null") return this.py ? "None" : "null";
    if (type.kind === "primitive" && (type.name === "bytes" || type.name === "stream")) {
      const out = this.expr(expr);
      if (out.tv.k !== "bytes") return this.fail(expr.line, `${type.name} values must be bytes, e.g. new TextEncoder().encode("…")`);
      return !this.py && type.name === "stream" ? `new java.io.ByteArrayInputStream(${out.code})` : out.code;
    }
    if (!this.isJson(expr) || (expr.kind !== "object" && expr.kind !== "array" && type.kind === "ref" && this.named(type.name)?.type.kind !== "object" && this.named(type.name)?.type.kind !== "union")) {
      return this.expr(expr).code;
    }
    switch (type.kind) {
      case "primitive":
        return this.primitive(expr, type.name);
      case "enum":
        return JSON.stringify(String(this.jsonValue(expr)));
      case "list": {
        if (expr.kind !== "array") return this.fail(expr.line, "expected an array");
        const items = expr.items.map((item) => this.coerce(item, type.item));
        return this.py ? `[${items.join(", ")}]` : `java.util.Arrays.asList(${items.join(", ")})`;
      }
      case "map": {
        if (expr.kind !== "object") return this.fail(expr.line, "expected an object");
        const entries = this.keyed(expr).map((entry) => [JSON.stringify(entry.key), this.coerce(entry.value, type.value)] as const);
        return this.py ? `{${entries.map(([key, value]) => `${key}: ${value}`).join(", ")}}` : `Map.ofEntries(${entries.map(([key, value]) => `Map.entry(${key}, ${value})`).join(", ")})`;
      }
      case "ref":
        return this.model(expr, type.name);
      default:
        return this.fail(expr.line, "inline object types are not supported");
    }
  }

  private primitive(expr: TExpr, name: string): string {
    const value = this.jsonValue(expr);
    const numeric = name === "int" || name === "number";
    const kindOk = value === null || (numeric ? typeof value === "number" : name === "bool" ? typeof value === "boolean" : name === "decimal" ? typeof value === "string" || typeof value === "number" : typeof value === "string");
    if (!kindOk) return this.fail(expr.line, `${JSON.stringify(value)} is not a ${name}`);
    switch (name) {
      case "decimal":
        return this.py ? `Decimal(${JSON.stringify(String(value))})` : `new java.math.BigDecimal(${JSON.stringify(String(value))})`;
      case "int":
        return this.py ? String(value) : `${String(value)}L`;
      case "number":
        return this.py || !Number.isInteger(value) ? String(value) : `${String(value)}.0`;
      case "bool":
        return this.py ? (value === true ? "True" : "False") : String(value);
      case "bytes":
      case "stream":
        return this.fail(expr.line, "bytes and streams are not supported in transpiled tests");
      default:
        return JSON.stringify(String(value));
    }
  }

  private model(expr: TExpr, name: string): string {
    const named = this.named(name);
    if (named === undefined || expr.kind !== "object") return this.fail(expr.line, `expected a ${name}`);
    const type = named.type;
    const entries = this.keyed(expr);
    if (type.kind === "union") {
      const tag = entries.find((entry) => entry.key === type.discriminator)?.value;
      const variant = type.variants.find((candidate) => tag?.kind === "string" && candidate.tag === tag.value);
      if (variant === undefined) return this.fail(expr.line, `${name} needs a known "${type.discriminator}"`);
      return this.model({ ...expr, entries: entries.filter((entry) => entry.key !== type.discriminator) }, variant.type);
    }
    if (type.kind !== "object") return this.fail(expr.line, `${name} is not a model`);
    const parts = entries.map((entry) => {
      const field = type.fields.find((candidate) => candidate.name === entry.key);
      if (field === undefined) return this.fail(entry.value.line, `${entry.key} is not a field of ${name}`);
      const value = this.coerce(entry.value, field.type);
      return this.py ? `${snake(field.name)}=${value}` : `.${camel(field.name)}(${value})`;
    });
    return this.py ? `${name}(${parts.join(", ")})` : `${name}.builder()${parts.join("")}.build()`;
  }

  // ---- expressions

  expr(expr: TExpr): Out {
    switch (expr.kind) {
      case "number":
        return { code: this.py || !Number.isInteger(expr.value) ? expr.text : `${expr.text}L`, tv: { k: "number", java: Number.isInteger(expr.value) ? "long" : "double" } };
      case "string":
        return { code: JSON.stringify(expr.value), tv: { k: "string" } };
      case "boolean":
        return { code: this.py ? (expr.value ? "True" : "False") : String(expr.value), tv: { k: "boolean" } };
      case "null":
        return { code: this.py ? "None" : "null", tv: { k: "null" } };
      case "object":
      case "array":
        return { code: this.rawJson(expr), tv: { k: "literal" } };
      case "unary":
        if (expr.op === "-" && expr.value.kind === "number") return this.expr({ ...expr.value, value: -expr.value.value, text: `-${expr.value.text}` });
        return this.fail(expr.line, "`!` is not supported in tests");
      case "await":
        return this.expr(expr.value);
      case "name":
        return this.name(expr);
      case "member":
        return this.member(expr);
      case "index":
        return this.index(expr);
      case "call":
        return this.call(expr);
      case "binary":
        return this.fail(expr.line, "comparisons are only supported inside assert.ok(…)");
      case "arrow":
      case "block":
        return this.fail(expr.line, "lambdas are only supported in assert.throws, assert.rejects and list.map", "SL-S002");
      case "new":
        return this.construct(expr);
      case "coalesce": {
        const left = this.expr(expr.left);
        const right = this.expr(expr.right);
        return { code: this.py ? `_coalesce(${left.code}, ${right.code})` : `coalesce(${left.code}, ${right.code})`, tv: left.tv };
      }
      case "instanceof":
        return this.fail(expr.line, "instanceof is only supported inside assert.ok(…)", "SL-S004");
      case "and":
        return this.fail(expr.line, "&& is only supported in an assert.rejects check", "SL-S004");
      case "regex":
        return this.fail(expr.line, "regular expressions are only supported in assert.match(…)", "SL-S004");
    }
  }

  private construct(expr: Extract<TExpr, { kind: "new" }>): Out {
    if (expr.name === "TextEncoder") return { code: "", tv: { k: "textEncoder" } };
    if (expr.name === "TextDecoder") return { code: "", tv: { k: "textDecoder" } };
    if (expr.name === "Uint8Array") {
      const items = expr.args[0];
      if (items?.kind !== "array" || !items.items.every((item) => item.kind === "number")) return this.fail(expr.line, "new Uint8Array needs an array of numbers");
      const numbers = items.items.map((item) => String(this.jsonValue(item)));
      // bytearray: bytes on Python 2.7 too, where bytes is str.
      return { code: this.py ? `bytearray([${numbers.join(", ")}])` : `new byte[] {${numbers.map((value) => `(byte) ${value}`).join(", ")}}`, tv: { k: "bytes" } };
    }
    return this.fail(expr.line, `new ${expr.name} is not supported in tests; TextEncoder, TextDecoder and Uint8Array are`);
  }

  /** list.map((x) => …) and list.at(i) on calls, events and list values. */
  private listMethod(expr: Extract<TExpr, { kind: "call" }>, list: Out, name: string): Out {
    const element: TV = list.tv.k === "calls" ? { k: "request" } : list.tv.k === "events" ? { k: "event" } : { k: "value", type: list.tv.k === "value" && list.tv.type?.kind === "list" ? list.tv.type.item : undefined };
    const [arg] = expr.args;
    if (name === "at") {
      if (arg === undefined || (arg.kind !== "number" && !(arg.kind === "unary" && arg.value.kind === "number"))) return this.fail(expr.line, "at(i) needs a number literal");
      const at = Number(this.jsonValue(arg));
      return { code: this.py ? `${list.code}[${at}]` : `${list.code}.get(${at < 0 ? `${list.code}.size() - ${-at}` : at})`, tv: element };
    }
    if (arg?.kind !== "arrow" || arg.params.length !== 1) return this.fail(expr.line, "map needs (item) => expression");
    const param = arg.params[0] ?? "item";
    const local = this.py ? snake(param) : param;
    const saved = this.vars.get(param);
    this.vars.set(param, { code: local, tv: element });
    const body = this.expr(arg.body);
    if (saved === undefined) this.vars.delete(param);
    else this.vars.set(param, saved);
    const code = this.py ? `[${body.code} for ${local} in ${list.code}]` : `${list.code}.stream().map((${local}) -> ${body.code}).collect(java.util.stream.Collectors.toList())`;
    return { code, tv: { k: "value", type: undefined } };
  }

  private name(expr: Extract<TExpr, { kind: "name" }>): Out {
    const local = this.vars.get(expr.name);
    if (local !== undefined) return local;
    const constant = this.file.constants.get(expr.name);
    if (constant !== undefined) return this.expr(constant);
    if (expr.name === "assert") return { code: "", tv: { k: "assert" } };
    if (expr.name === "JSON") return { code: "", tv: { k: "json" } };
    const imported = this.file.imports.get(expr.name);
    if (imported === "examples") return { code: this.py ? "examples" : `${this.ir.name}Examples`, tv: { k: "examples" } };
    if (imported !== undefined) {
      const builtins: Readonly<Record<string, readonly [string, string]>> = {
        ApiError: ["ApiError", "ApiException"],
        DecodeError: ["DecodeError", "DecodeException"],
        TransportError: ["TransportError", "TransportException"],
      };
      const builtin = builtins[imported];
      if (builtin !== undefined) return { code: "", tv: { k: "errorClass", python: builtin[0], java: builtin[1] } };
      const error = this.ir.operations.flatMap((operation) => operation.errors).find((candidate) => tsErrorClass(candidate.name) === imported);
      if (error !== undefined) return { code: "", tv: { k: "errorClass", python: tsErrorClass(error.name), java: javaException(error.name) } };
    }
    return this.fail(expr.line, `${expr.name} is not available in transpiled tests`);
  }

  private operation(name: string, line: number): Operation {
    const operation = this.ir.operations.find((candidate) => candidate.name === name);
    return operation ?? this.fail(line, `${name} is not an operation`);
  }

  private member(expr: Extract<TExpr, { kind: "member" }>): Out {
    const object = this.expr(expr.object);
    const { tv, code } = object;
    const name = expr.name;
    const method = (on: TV): Out => ({ code, tv: { k: "method", name, on } });
    switch (tv.k) {
      case "client":
        if (name === "raw") return { code: this.py ? `${code}.raw` : `${code}.raw()`, tv: { k: "rawClient" } };
        return { code: `${code}.${this.py ? snake(name) : camel(name)}`, tv: { k: "clientOp", op: this.operation(name, expr.line), raw: false } };
      case "rawClient":
        return { code: `${code}.${this.py ? snake(name) : camel(name)}`, tv: { k: "clientOp", op: this.operation(name, expr.line), raw: true } };
      case "mock":
        if (name === "clock") return { code: this.py ? `${code}.clock` : `${code}.clock()`, tv: { k: "clock" } };
        if (name === "events") return { code: this.py ? `${code}.events` : `${code}.events()`, tv: { k: "events" } };
        if (name === "transport") return this.fail(expr.line, "mock.transport is not supported in transpiled tests");
        return { code: this.py ? `${code}.${snake(name)}` : `${code}.${camel(name)}()`, tv: { k: "opMock", op: this.operation(name, expr.line) } };
      case "opMock":
        if (name === "then") return { code: this.py ? `${code}.then` : `${code}.then()`, tv };
        if (name === "calls") return { code: this.py ? `${code}.calls` : `${code}.calls()`, tv: { k: "calls" } };
        if (name === "returns" || name === "fails") return method(tv);
        return this.fail(expr.line, `mock operations have no ${name} in transpiled tests`);
      case "calls":
      case "events":
        if (name === "length") return { code: this.py ? `len(${code})` : `${code}.size()`, tv: { k: "number", java: "int" } };
        if (name === "map" || name === "at") return method(tv);
        return this.fail(expr.line, `${name} is not supported on a list here`);
      case "json":
        if (name === "parse") return method(tv);
        return this.fail(expr.line, `JSON.${name} is not supported in tests`);
      case "textEncoder":
        if (name === "encode") return method(tv);
        return this.fail(expr.line, `TextEncoder has encode(), not ${name}`);
      case "textDecoder":
        if (name === "decode") return method(tv);
        return this.fail(expr.line, `TextDecoder has decode(), not ${name}`);
      case "error": {
        const reads: Readonly<Record<string, readonly [string, string, TV]>> = {
          status: [".status", ".status()", { k: "number", java: "int" }],
          body: [".body", ".body()", { k: "value", type: undefined }],
          retryable: [".retryable", ".retryable()", { k: "boolean" }],
          name: [".name", ".name()", { k: "string" }],
          requestId: [".request_id", ".requestId()", { k: "string" }],
          message: ["", ".getMessage()", { k: "string" }],
        };
        const read = reads[name];
        if (read === undefined) return this.fail(expr.line, `errors have status, body, retryable, name, requestId and message, not ${name}`);
        if (name === "message" && this.py) return { code: `str(${code})`, tv: read[2] };
        return { code: `${code}${this.py ? read[0] : read[1]}`, tv: read[2] };
      }
      case "request":
        if (name === "body") return { code: this.py ? `${code}.body` : `${code}.body()`, tv: { k: "bytes" } };
        if (name === "header") return method(tv);
        if (name === "url" || name === "method") return { code: this.py ? `${code}.${name}` : `${code}.${name}()`, tv: { k: "string" } };
        return this.fail(expr.line, `a recorded request has no ${name} in transpiled tests`);
      case "clock":
        if (name === "now") return method(tv);
        return this.fail(expr.line, `the clock has no ${name}`);
      case "event":
        if (name === "name") return { code: this.py ? `${code}[0]` : `${code}.name()`, tv: { k: "string" } };
        if (name === "fields") return { code: this.py ? `${code}[1]` : `${code}.fields()`, tv: { k: "value", type: undefined } };
        return this.fail(expr.line, `an event has name and fields, not ${name}`);
      case "raw":
        if (name === "data") return { code: this.py ? `${code}.data` : `${code}.data()`, tv: { k: "value", type: tv.op.returns } };
        if (name === "response") return { code: this.py ? `${code}.response` : `${code}.response()`, tv: { k: "response" } };
        return this.fail(expr.line, `a raw result has data and response, not ${name}`);
      case "response":
        if (name === "status") return { code: this.py ? `${code}.status` : `${code}.status()`, tv: { k: "number", java: "int" } };
        if (name === "header") return method(tv);
        return this.fail(expr.line, `a response has no ${name} in transpiled tests`);
      case "examples": {
        const named = this.named(name);
        if (named === undefined) return this.fail(expr.line, `examples.${name} does not exist`);
        return { code: this.py ? `${code}.${name}` : `${code}.${camel(name)}`, tv: { k: "example", type: named } };
      }
      case "value":
        return this.valueMember(expr, object, name);
      default:
        return this.fail(expr.line, `${name} is not supported here`);
    }
  }

  private valueMember(expr: TExpr, object: Out, name: string): Out {
    const type = object.tv.k === "value" ? object.tv.type : undefined;
    if (type?.kind === "list" && name === "length") return { code: this.py ? `len(${object.code})` : `${object.code}.size()`, tv: { k: "number", java: "int" } };
    if (type?.kind === "list" && (name === "map" || name === "at")) return { code: object.code, tv: { k: "method", name, on: object.tv } };
    const named = type?.kind === "ref" ? this.named(type.name) : undefined;
    if (named?.type.kind !== "object") return this.fail(expr.line, `reading ${name} needs a model value`);
    const field = named.type.fields.find((candidate) => candidate.name === name);
    if (field === undefined) return this.fail(expr.line, `${named.name} has no field ${name}`);
    const read = this.py ? `${object.code}.${snake(field.name)}` : `${object.code}.${camel(field.name)}()`;
    const code = field.optional ? (this.py ? `_opt(${read})` : `${read}.orElse(null)`) : read;
    return { code, tv: { k: "value", type: field.type } };
  }

  private index(expr: Extract<TExpr, { kind: "index" }>): Out {
    const object = this.expr(expr.object);
    if (expr.index.kind !== "number" || !Number.isInteger(expr.index.value)) return this.fail(expr.line, "indexes must be integer literals");
    const at = String(expr.index.value);
    const element = (tv: TV): Out => ({ code: this.py ? `${object.code}[${at}]` : `${object.code}.get(${at})`, tv });
    if (object.tv.k === "calls") return element({ k: "request" });
    if (object.tv.k === "events") return element({ k: "event" });
    if (object.tv.k === "value" && object.tv.type?.kind === "list") return element({ k: "value", type: object.tv.type.item });
    return this.fail(expr.line, "indexing is supported on calls, events and lists");
  }

  private clientCall(expr: Extract<TExpr, { kind: "call" }>, callee: Out & { tv: Extract<TV, { k: "clientOp" }> }): Out {
    const op = callee.tv.op;
    const argument = expr.args[0] === undefined ? undefined : this.literal(expr.args[0]);
    if (argument !== undefined && argument.kind !== "object") return this.fail(expr.line, "pass operation arguments as an object literal");
    const given = new Map((argument === undefined ? [] : this.keyed(argument)).map((entry) => [entry.key, entry.value] as const));
    for (const key of given.keys()) {
      if (key !== "body" && !op.params.some((param) => param.name === key)) return this.fail(expr.line, `${op.name} has no parameter ${key}`);
    }
    const positional = op.params.filter((param) => param.in === "path").map((param) => {
      const value = given.get(param.name);
      return value === undefined ? this.fail(expr.line, `${op.name} needs ${param.name}`) : this.coerce(value, param.type);
    });
    const body = given.get("body");
    if (op.body !== undefined) {
      if (body === undefined) return this.fail(expr.line, `${op.name} needs a body`);
      positional.push(this.coerce(body, op.body));
    }
    const named = op.params.flatMap((param) => {
      const value = param.in === "path" ? undefined : given.get(param.name);
      return value === undefined ? [] : [{ param, value: this.coerce(value, param.type) }];
    });
    let args: string[];
    if (this.py) {
      args = [...positional, ...named.map(({ param, value }) => `${snake(param.name)}=${value}`)];
    } else {
      const needsParams = named.length > 0 || op.params.some((param) => param.in !== "path" && !param.optional);
      const params = `${pascal(op.name)}Params.builder()${named.map(({ param, value }) => `.${camel(param.name)}(${value})`).join("")}.build()`;
      args = needsParams ? [...positional, params] : positional;
    }
    const code = `${callee.code}(${args.join(", ")})`;
    const bytes = op.returns?.kind === "primitive" && (op.returns.name === "bytes" || op.returns.name === "stream");
    return { code, tv: callee.tv.raw ? { k: "raw", op } : op.returns === undefined ? { k: "null" } : bytes ? { k: "bytes" } : { k: "value", type: op.returns } };
  }

  private call(expr: Extract<TExpr, { kind: "call" }>): Out {
    const callee = this.expr(expr.callee);
    const tv = callee.tv;
    if (tv.k === "clientOp") return this.clientCall(expr, { ...callee, tv });
    if (tv.k === "example") return this.example(expr, callee.code, tv.type);
    if (tv.k !== "method") return this.fail(expr.line, "this call is not supported in transpiled tests");
    const on = tv.on;
    if (tv.name === "map" || tv.name === "at") return this.listMethod(expr, { code: callee.code, tv: on }, tv.name);
    const [first] = expr.args;
    if (on.k === "json" && first !== undefined) return { code: this.py ? `json.loads(${this.expr(first).code})` : `Json.parse(${this.expr(first).code})`, tv: { k: "value", type: undefined } };
    if (on.k === "textEncoder" && first !== undefined) {
      const text = this.expr(first).code;
      return { code: this.py ? `bytearray((${text}).encode("utf-8"))` : `${text}.getBytes(java.nio.charset.StandardCharsets.UTF_8)`, tv: { k: "bytes" } };
    }
    if (on.k === "textDecoder" && first !== undefined) {
      const bytes = this.expr(first).code;
      return { code: this.py ? `(${bytes}).decode("utf-8")` : `new String(${bytes}, java.nio.charset.StandardCharsets.UTF_8)`, tv: { k: "string" } };
    }
    if (on.k === "opMock" && tv.name === "returns") {
      const value = expr.args[0];
      const op = on.op;
      const literal = value === undefined ? undefined : this.literal(value);
      const spread = literal?.kind === "object" && literal.entries.some((entry) => "spread" in entry);
      const code =
        value === undefined || value.kind === "null"
          ? this.py ? "None" : "null"
          : spread
            ? this.rawJson(value)
            : op.returns !== undefined && this.isJson(value)
              ? this.tryCoerce(value, op.returns)
              : this.expr(value).code;
      return { code: `${callee.code}.returns(${code})`, tv: on };
    }
    if (on.k === "opMock" && tv.name === "fails") {
      const [status, body] = expr.args;
      if (status?.kind !== "number") return this.fail(expr.line, "fails(status) needs a number literal");
      return { code: `${callee.code}.fails(${[String(status.value), ...(body === undefined ? [] : [this.rawJson(body)])].join(", ")})`, tv: on };
    }
    if ((on.k === "request" || on.k === "response") && tv.name === "header") {
      const [name] = expr.args;
      if (name === undefined) return this.fail(expr.line, "header(name) needs a name");
      return { code: `${callee.code}.header(${this.expr(name).code})`, tv: { k: "string" } };
    }
    if (on.k === "clock" && tv.name === "now") return { code: `${callee.code}.now()`, tv: { k: "number", java: "long" } };
    return this.fail(expr.line, `${tv.name}(…) is not supported in transpiled tests`);
  }

  /** returns() prefers a typed model; a value the types cannot express (an unknown variant) is sent as raw JSON. */
  private tryCoerce(value: TExpr, type: TypeNode): string {
    try {
      return this.coerce(value, type);
    } catch (error: unknown) {
      if (error instanceof TranspileError) return this.rawJson(value);
      throw error;
    }
  }

  private example(expr: Extract<TExpr, { kind: "call" }>, code: string, named: NamedType): Out {
    const overrides = expr.args[0] === undefined ? undefined : this.literal(expr.args[0]);
    if (named.type.kind === "union") return { code: this.py ? `${code}()` : `${code}()`, tv: { k: "value", type: { kind: "ref", name: named.name } } };
    if (named.type.kind !== "object") return this.fail(expr.line, `examples.${named.name} is not a model`);
    if (overrides !== undefined && overrides.kind !== "object") return this.fail(expr.line, "example overrides must be an object literal");
    const fields = named.type.fields;
    const parts = (overrides === undefined ? [] : this.keyed(overrides)).map((entry) => {
      const field = fields.find((candidate) => candidate.name === entry.key);
      if (field === undefined) return this.fail(entry.value.line, `${entry.key} is not a field of ${named.name}`);
      const value = this.coerce(entry.value, field.type);
      return this.py ? `${snake(field.name)}=${value}` : `.${camel(field.name)}(${value})`;
    });
    return { code: this.py ? `${code}(${parts.join(", ")})` : `${code}()${parts.join("")}.build()`, tv: { k: "value", type: { kind: "ref", name: named.name } } };
  }

  // ---- statements

  /** Lines of one statement; Python indentation is relative to the test body. */
  statement(statement: TStmt): string[] {
    switch (statement.kind) {
      case "mockClient":
        return this.mockClient(statement);
      case "const": {
        const out = this.expr(statement.value);
        const name = this.py ? snake(statement.name) : statement.name;
        this.vars.set(statement.name, { code: name, tv: out.tv.k === "literal" ? { k: "value", type: undefined } : out.tv });
        return [this.py ? `${name} = ${out.code}` : `var ${name} = ${out.code};`];
      }
      case "expression":
        return this.expressionStatement(statement.value);
      case "return":
        if (statement.value.kind === "boolean" && statement.value.value) return [];
        return this.fail(statement.line, "a check ends with `return true`; put conditions in assertions", "SL-S004");
    }
  }

  private mockClient(statement: Extract<TStmt, { kind: "mockClient" }>): string[] {
    const config = statement.config === undefined ? undefined : this.literal(statement.config);
    if (config !== undefined && config.kind !== "object") return this.fail(statement.line, "mockClient takes an object literal", "SL-S002");
    const fields = this.ir.middlewares.flatMap((middleware) => middleware.config);
    const settings = (config === undefined ? [] : this.keyed(config)).map((entry) => {
      const field = fields.find((candidate) => candidate.name === entry.key);
      if (field === undefined) return this.fail(entry.value.line, `${entry.key} is not a client option`, "SL-S002");
      return [field.name, this.coerce(entry.value, field.type)] as const;
    });
    this.vars.set("client", { code: "client", tv: { k: "client" } });
    this.vars.set("mock", { code: "mock", tv: { k: "mock" } });
    if (this.py) return [`client, mock = mock_client(${settings.map(([name, value]) => `${snake(name)}=${value}`).join(", ")})`];
    const mock = `${this.ir.name}Mock`;
    const create = settings.length === 0 ? `${mock}.create()` : `${mock}.create((builder) -> builder${settings.map(([name, value]) => `.${camel(name)}(${value})`).join("")})`;
    return [`var mock = ${create};`, `var client = mock.client();`];
  }

  private expressionStatement(value: TExpr): string[] {
    const call = value.kind === "await" ? value.value : value;
    if (call.kind === "call" && call.callee.kind === "member" && call.callee.object.kind === "name" && call.callee.object.name === "assert" && !this.vars.has("assert")) {
      return this.assertion(call.callee.name, call.args, call.line);
    }
    const out = this.expr(value);
    return [this.py ? out.code : `${out.code};`];
  }

  private actual(expr: TExpr): string {
    const out = this.expr(expr);
    return this.py ? `_plain(${out.code})` : `plain(${out.code})`;
  }

  private errorClass(expr: TExpr, line: number): Extract<TV, { k: "errorClass" }> {
    const out = this.expr(expr);
    return out.tv.k === "errorClass" ? out.tv : this.fail(line, "expected an error class imported from the SDK", "SL-S004");
  }

  private assertion(name: string, args: readonly TExpr[], line: number): string[] {
    const [first, second] = args;
    switch (name) {
      case "equal":
      case "strictEqual":
      case "deepEqual":
      case "deepStrictEqual":
      case "notEqual":
      case "notStrictEqual":
      case "notDeepStrictEqual": {
        if (first === undefined || second === undefined) return this.fail(line, `assert.${name} needs two values`, "SL-S004");
        const negate = name.startsWith("not");
        const left = this.expr(first);
        if (left.tv.k === "bytes") {
          const right = this.expr(second).code;
          return [this.py ? `self.${negate ? "assertNotEqual" : "assertEqual"}(${left.code}, ${right})` : `assertEquals(${right}, ${left.code});`];
        }
        const actual = this.py ? `_plain(${left.code})` : `plain(${left.code})`;
        const expected = this.rawJson(second);
        if (this.py) return [`self.${negate ? "assertFalse" : "assertTrue"}(_strict(${actual}, ${expected}), (${actual}, ${expected}))`];
        return [negate ? `assertTrue(!java.util.Objects.equals(${expected}, ${actual}), "values should differ");` : `assertEquals(${expected}, ${actual});`];
      }
      case "match": {
        if (first === undefined || second?.kind !== "regex") return this.fail(line, "assert.match needs a value and a regular expression literal", "SL-S004");
        if (/[^i]/.test(second.flags)) return this.fail(line, `regular expression flags other than i are not supported (/${second.pattern}/${second.flags})`, "SL-S004");
        const pattern = `${second.flags.includes("i") ? "(?i)" : ""}${second.pattern}`;
        const value = this.expr(first).code;
        return [this.py ? `self.assertRegex(${value}, ${JSON.stringify(pattern)})` : `assertTrue(java.util.regex.Pattern.compile(${JSON.stringify(pattern)}).matcher(${value}).find(), ${JSON.stringify(pattern)});`];
      }
      case "ok": {
        if (first?.kind === "instanceof") {
          const type = this.errorClass(first.type, line);
          const value = this.expr(first.value).code;
          return [this.py ? `self.assertIsInstance(${value}, ${type.python})` : `assertTrue(${value} instanceof ${type.java}, "instanceof ${type.java}");`];
        }
        if (first?.kind !== "binary") return this.fail(line, "assert.ok is supported for a === b, a !== b and x instanceof ErrorClass", "SL-S004");
        const same = this.py ? `_strict(${this.actual(first.left)}, ${this.rawJson(first.right)})` : `java.util.Objects.equals(${this.rawJson(first.right)}, ${this.actual(first.left)})`;
        const condition = first.op === "===" ? same : this.py ? `not (${same})` : `!${same}`;
        return [this.py ? `self.assertTrue(${condition})` : `assertTrue(${condition}, "assert.ok");`];
      }
      case "rejects":
      case "throws": {
        if (first === undefined || second === undefined) return this.fail(line, `assert.${name} needs a call and an error class`, "SL-S004");
        const action = name === "throws" ? (first.kind === "arrow" ? first.body : this.fail(line, "assert.throws needs () => …", "SL-S004")) : first;
        const code = this.expr(action).code;
        if (second.kind === "block") return this.rejectsWith(code, second, line);
        if (second.kind === "arrow") return this.rejectsWith(code, { kind: "block", line: second.line, params: second.params, statements: this.conjuncts(second.body) }, line);
        const error = this.errorClass(second, line);
        return this.py ? [`with self.assertRaises(${error.python}):`, `    ${code}`] : [`assertThrows(${error.java}.class, () -> ${code});`];
      }
      default:
        return this.fail(line, `assert.${name} is not supported in transpiled tests`, "SL-S004");
    }
  }

  /** (error) => a && b && c as a check: each part becomes an assertion. */
  private conjuncts(body: TExpr): TStmt[] {
    if (body.kind === "and") return [...this.conjuncts(body.left), ...this.conjuncts(body.right)];
    const assertOk = (value: TExpr): TStmt => ({ kind: "expression", line: body.line, value: { kind: "call", line: body.line, callee: { kind: "member", line: body.line, object: { kind: "name", line: body.line, name: "assert" }, name: "ok" }, args: [value] } });
    if (body.kind === "instanceof" || body.kind === "binary") return [assertOk(body)];
    return [assertOk({ kind: "binary", line: body.line, op: "===", left: body, right: { kind: "boolean", line: body.line, value: true } })];
  }

  /** assert.rejects(call, (error) => { assert…; return true; }): the error is caught, then checked. */
  private rejectsWith(call: string, check: Extract<TExpr, { kind: "block" }>, line: number): string[] {
    const param = check.params[0];
    if (param === undefined) return this.fail(line, "the check needs the error as its parameter", "SL-S004");
    const instance = check.statements.flatMap((statement) => {
      const value = statement.kind === "expression" ? statement.value : undefined;
      const arg = value?.kind === "call" ? value.args[0] : undefined;
      return arg?.kind === "instanceof" && arg.value.kind === "name" && arg.value.name === param ? [this.errorClass(arg.type, line)] : [];
    })[0];
    const type = instance ?? { k: "errorClass" as const, python: "ApiError", java: "ApiException" };
    const local = this.py ? snake(param) : param;
    this.vars.set(param, { code: local, tv: { k: "error", java: type.java } });
    const body = check.statements.flatMap((statement) => this.statement(statement));
    return this.py
      ? [`with self.assertRaises(${type.python}) as caught:`, `    ${call}`, `${local} = caught.exception`, ...body]
      : // A block of its own: a test may check several rejections, each with an `error` of its own.
        ["{", `    var ${local} = assertThrows(${type.java}.class, () -> ${call});`, ...body.map((line) => `    ${line}`), "}"];
  }

  resetVars(): void {
    this.vars = new Map();
  }
}

function methodName(name: string, taken: Set<string>, python: boolean): string {
  const base = python ? `test_${snake(name) || "case"}` : `test${pascal(name) || "Case"}`;
  let candidate = /^[A-Za-z_]/.test(base) ? base : `test_${base}`;
  for (let index = 2; taken.has(candidate); index += 1) candidate = `${base}${python ? "_" : ""}${index}`;
  taken.add(candidate);
  return candidate;
}

/** Translates every test of a file it can; the rest are listed with the rule they break. */
export function translateTests(ir: Ir, file: TestFile, target: TestTarget): TranslatedTests {
  const translator = new Translator(ir, file, target);
  const python = target.language === "python";
  const base = file.file.replace(/^.*\//, "").replace(/\.test\.ts$/, "").replace(/\.ts$/, "");
  const methods: string[][] = [];
  const translated: string[] = [];
  const skipped: { name: string; reason: string }[] = [];
  const taken = new Set<string>();
  for (const testCase of file.tests) {
    if (!Array.isArray(testCase.body)) {
      skipped.push({ name: testCase.name, reason: (testCase.body as { skipped: string }).skipped });
      continue;
    }
    translator.resetVars();
    try {
      const lines = (testCase.body as readonly TStmt[]).flatMap((statement) => translator.statement(statement));
      const method = methodName(testCase.name, taken, python);
      methods.push(
        python
          ? [`    def ${method}(self):`, `        """${testCase.name.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"""`, ...lines.map((line) => `        ${line}`)]
          : [`    /** ${testCase.name.replaceAll("*/", "*&#47;")} */`, "    @Test", `    public void ${method}() {`, ...lines.map((line) => `        ${line}`), "    }"],
      );
      translated.push(testCase.name);
    } catch (error: unknown) {
      if (!(error instanceof TranspileError)) throw error;
      skipped.push({ name: testCase.name, reason: error.message });
    }
  }
  const header = `Transpiled by sdkloom from ${file.file}. Do not edit: change the TypeScript test instead.`;
  if (target.language === "python") {
    const code = [
      `# ${header}`,
      "# -*- coding: utf-8 -*-",
      "# Python 2.7 and 3: the tests also run against the py27 variant.",
      "from __future__ import absolute_import, division, unicode_literals",
      "",
      "import json  # noqa: F401",
      "import unittest",
      "import warnings",
      "from decimal import Decimal  # noqa: F401",
      "",
      'if not hasattr(unittest.TestCase, "assertRegex"):  # Python 2.7',
      "    unittest.TestCase.assertRegex = unittest.TestCase.assertRegexpMatches",
      "",
      `from ${target.module} import *  # noqa: F401,F403`,
      `from ${target.module}._runtime.models import UNSET, to_plain`,
      `from ${target.module}.testing import examples, mock_client  # noqa: F401`,
      "",
      "",
      "# Deprecated operations still run in tests; their warnings are noise here.",
      'warnings.simplefilter("ignore", DeprecationWarning)',
      "",
      "",
      "def _opt(value):",
      "    return None if value is UNSET else value",
      "",
      "",
      "def _plain(value):",
      "    return to_plain(_opt(value))",
      "",
      "",
      "def _strict(left, right):",
      '    """Deep equality like assert.deepStrictEqual on JSON values: true is not 1, 2 is 2.0."""',
      "    if isinstance(left, bool) or isinstance(right, bool):",
      "        return isinstance(left, bool) and isinstance(right, bool) and left == right",
      "    if isinstance(left, dict) and isinstance(right, dict):",
      "        return left.keys() == right.keys() and all(_strict(left[key], right[key]) for key in left)",
      "    if isinstance(left, (list, tuple)) and isinstance(right, (list, tuple)):",
      "        return len(left) == len(right) and all(_strict(a, b) for a, b in zip(left, right))",
      "    if left != right:",
      "        return False",
      "    return isinstance(left, (int, float)) == isinstance(right, (int, float))",
      "",
      "",
      "def _coalesce(value, other):",
      "    return other if value is None or value is UNSET else value",
      "",
      "",
      `class ${pascal(base)}Test(unittest.TestCase):`,
      ...(methods.length === 0 ? ["    pass"] : methods.flatMap((method, index) => [...(index === 0 ? [] : [""]), ...method])),
      "",
    ].join("\n");
    return { path: `test_${snake(base)}_transpiled.py`, code, translated, skipped };
  }
  const className = `${pascal(base)}TranspiledTest`;
  const pkg = target.javaPackage;
  const code = [
    `// ${header}`,
    "package transpiled;",
    "",
    `import static ${pkg}.runtime.Assert.assertEquals;`,
    `import static ${pkg}.runtime.Assert.assertThrows;`,
    `import static ${pkg}.runtime.Assert.assertTrue;`,
    "",
    `import ${pkg}.*;`,
    `import ${pkg}.runtime.*;`,
    `import ${pkg}.testing.*;`,
    "import java.util.Map;",
    "import java.util.Optional;",
    "",
    `@SuppressWarnings({"deprecation", "unused"})`,
    `public class ${className} {`,
    "    private static Object plain(Object value) {",
    "        Object present = value instanceof Optional ? ((Optional<?>) value).orElse(null) : value;",
    "        return Json.parse(Json.write(present));",
    "    }",
    "",
    "    private static <T> T coalesce(T value, T other) {",
    "        return value != null ? value : other;",
    "    }",
    "",
    "    @SuppressWarnings(\"unchecked\")",
    "    private static Map<String, Object> spreadAll(Object base, Object other) {",
    "        Map<String, Object> result = new java.util.LinkedHashMap<>((Map<String, Object>) base);",
    "        result.putAll((Map<String, Object>) other);",
    "        return result;",
    "    }",
    "",
    "    private static Map<String, Object> spread(Object base, String key, Object value) {",
    "        return spreadAll(base, java.util.Collections.singletonMap(key, value));",
    "    }",
    ...methods.flatMap((method) => ["", ...method]),
    "}",
    "",
  ].join("\n");
  return { path: `transpiled/${className}.java`, code, className: `transpiled.${className}`, translated, skipped };
}
