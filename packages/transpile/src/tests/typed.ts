// Translates parsed test cases to the statically typed languages: Go, Rust and C#. One engine walks the test (the
// rules SL-S002 to SL-S004 are checked here) and a Dialect writes the target's code. Everything that is not a plain
// primitive goes through JSON: a model value is the language's own decoder applied to a JSON value, so tests build
// the same objects a server response would, unions and unknown variants included.
//
// Fact-forcing note (hook): the engine is called by tests/translate.ts (translateTests); it owns no data schema; the
// user's instruction was "hepsini çözelim" (solve all open issues).

import type { Ir, NamedType, Operation, Param, TypeNode } from "@sdkloom/ir";
import { TranspileError } from "../errors.ts";
import type { TestFile, TExpr, TStmt } from "./ast.ts";
import { conjuncts, Literals, tsErrorClass } from "./literals.ts";

/** An error class a test imports from the SDK. */
export interface ErrorClass {
  readonly ts: string;
  /** api is the base class of every HTTP error; declared is one named in the definition. */
  readonly kind: "api" | "declared" | "decode" | "transport";
  /** The declared error's name, e.g. "PaymentDeclined"; empty for the others. */
  readonly name: string;
}

export type ErrorField = "status" | "body" | "retryable" | "name" | "requestId" | "message";
export type ElementKind = "request" | "event" | "value";

type TV =
  | { readonly k: "client" | "rawClient" | "mock" | "calls" | "request" | "clock" | "events" | "event" | "examples" | "response" | "assert" }
  | { readonly k: "clientOp"; readonly op: Operation; readonly raw: boolean }
  | { readonly k: "opMock"; readonly op: Operation }
  | { readonly k: "method"; readonly name: string; readonly on: TV }
  | { readonly k: "example"; readonly type: NamedType }
  | { readonly k: "raw"; readonly op: Operation }
  | { readonly k: "value"; readonly type: TypeNode | undefined }
  | { readonly k: "string" | "optString" | "boolean" | "null" | "literal" | "number" | "bytes" | "json" | "textEncoder" | "textDecoder" }
  | { readonly k: "errorClass"; readonly cls: ErrorClass }
  | { readonly k: "error"; readonly cls: ErrorClass };

export interface Out {
  readonly code: string;
  readonly tv: TV;
}

/** A client call, as the dialect needs it. */
export interface Invocation {
  readonly receiver: string;
  readonly op: Operation;
  readonly raw: boolean;
  /** Path parameters, then the body, already as values of the target. */
  readonly positional: readonly string[];
  readonly params: readonly { readonly param: Param; readonly code: string }[];
  /** The operation has query or header parameters: its params object is part of the signature. */
  readonly needsParams: boolean;
}

/** What a dialect writes. Every method returns code; the engine never looks inside it. */
export interface Dialect {
  readonly language: "go" | "rust" | "csharp";
  /** The file the tests go to, relative to the workspace. */
  path(base: string): string;
  local(name: string): string;
  // literals
  string(text: string): string;
  int(text: string): string;
  float(text: string): string;
  bool(value: boolean): string;
  // JSON values: parsed from text when the literal is plain, built from parts when it is not
  parse(text: string): string;
  /** JSON parsed at run time from a string value (the code of a string expression). */
  parseCode(code: string): string;
  jsonObject(entries: readonly { readonly key: string; readonly code: string }[]): string;
  jsonArray(items: readonly string[]): string;
  jsonSpread(base: string, other: string): string;
  /** The JSON of a typed value; union is set for a value whose static type is a union (its tag must be written). */
  plain(code: string, union?: string): string;
  // typed values
  primitive(name: string, value: unknown): string;
  decodeAs(type: TypeNode, json: string): string;
  optional(code: string): string;
  /** Bytes given where the operation takes a body: a stream is a reader in some languages. */
  bytesBody(code: string, stream: boolean): string;
  /** A stream result (a reader the dialect hands over as the body arrives) read whole into bytes; identity when omitted. */
  streamResult?(code: string): string;
  bytes(values: readonly number[]): string;
  utf8(text: string): string;
  text(bytes: string): string;
  // the client and the mock
  mockClient(settings: readonly { readonly name: string; readonly code: string; readonly optional: boolean }[]): string[];
  rawClient(client: string): string;
  invoke(call: Invocation, mode: "value" | "call"): string;
  mockOp(mock: string, op: Operation): string;
  mockClock(mock: string): string;
  mockEvents(mock: string): string;
  calls(mockOp: string): string;
  then(mockOp: string): string;
  returns(mockOp: string, kind: "typed" | "bytes" | "nothing", value: string): string;
  fails(mockOp: string, status: number, body: string | undefined): string;
  // lists
  length(code: string): string;
  at(code: string, index: number): string;
  map(list: string, param: string, element: ElementKind, itemType: TypeNode | undefined, body: string): string | undefined;
  /** A header read (a value that may be absent) with a fallback text. */
  orElse(value: string, fallback: string): string;
  // reads
  header(owner: string, name: string): string;
  requestField(request: string, name: "url" | "method" | "body"): string;
  now(clock: string): string;
  eventField(event: string, name: "name" | "fields"): string;
  rawField(raw: string, op: Operation, name: "data" | "response"): string;
  responseField(response: string, name: "status"): string;
  modelField(code: string, owner: NamedType, field: { readonly name: string }): string;
  errorField(error: string, cls: ErrorClass, name: ErrorField): string | undefined;
  example(type: NamedType): string;
  // assertions
  assertJson(actual: string, expected: string, negate: boolean): string;
  assertBytes(actual: string, expected: string, negate: boolean): string;
  /** A regular expression test, or undefined when the dialect cannot honour the pattern. */
  assertMatch(value: string, pattern: string, ignoreCase: boolean): string | undefined;
  assertCondition(condition: string, message: string): string;
  jsonSame(actual: string, expected: string): string;
  not(condition: string): string;
  assertInstance(error: string, cls: ErrorClass): string;
  /** Awaits a failing call: lines that declare `local` as the error, then the checks. */
  rejects(call: string, invocation: { readonly op: Operation; readonly raw: boolean } | undefined, cls: ErrorClass | undefined, local: string | undefined, body: readonly string[]): string[];
  throws(code: string, cls: ErrorClass): string[];
  // statements and the file
  declare(name: string, code: string): string[];
  statement(code: string): string[];
  file(header: string, base: string, tests: readonly { readonly name: string; readonly lines: readonly string[] }[]): string;
}

class Engine {
  private vars = new Map<string, Out>();
  private expectError = false;
  private line = 0;
  private readonly ir: Ir;
  private readonly file: TestFile;
  private readonly d: Dialect;
  private readonly lit: Literals;

  constructor(ir: Ir, file: TestFile, dialect: Dialect) {
    this.ir = ir;
    this.file = file;
    this.d = dialect;
    this.lit = new Literals(file, (name) => this.vars.has(name));
  }

  fail(line: number, message: string, rule = "SL-S003"): never {
    throw new TranspileError(this.file.file, line, message, rule);
  }

  resetVars(): void {
    this.vars = new Map();
    this.expectError = false;
  }

  private named(name: string): NamedType | undefined {
    return this.ir.types.find((candidate) => candidate.name === name);
  }

  private operation(name: string, line: number): Operation {
    return this.ir.operations.find((candidate) => candidate.name === name) ?? this.fail(line, `${name} is not an operation`);
  }

  // ---- JSON values

  /** The JSON of a value: plain literals are parsed from text, anything dynamic is built from parts. */
  rawJson(source: TExpr): string {
    const expr = this.lit.literal(source);
    if (this.lit.isJson(expr)) return this.d.parse(JSON.stringify(this.lit.jsonValue(expr)));
    if (expr.kind === "object") {
      const parts: string[] = [];
      let pending: { key: string; code: string }[] = [];
      const flush = (): void => {
        if (pending.length > 0) parts.push(this.d.jsonObject(pending));
        pending = [];
      };
      expr.entries.forEach((entry) => {
        if ("spread" in entry) {
          flush();
          parts.push(this.rawJson(entry.spread));
        } else {
          pending.push({ key: entry.key, code: this.rawJson(entry.value) });
        }
      });
      flush();
      return parts.reduce((acc, part) => this.d.jsonSpread(acc, part));
    }
    if (expr.kind === "array") return this.d.jsonArray(expr.items.map((item) => this.rawJson(item)));
    return this.plainOf(this.expr(expr));
  }

  /** The JSON of a typed value, writing a union's tag when the static type is a union. */
  private plainOf(out: Out): string {
    const type = out.tv.k === "value" ? out.tv.type : undefined;
    const union = type?.kind === "ref" && this.named(type.name)?.type.kind === "union" ? type.name : undefined;
    if (type?.kind === "list" || type?.kind === "map") {
      const inner = type.kind === "list" ? type.item : type.value;
      if (inner.kind === "ref" && this.named(inner.name)?.type.kind === "union") this.fail(this.line, "lists of union values cannot be compared in transpiled tests");
    }
    return this.d.plain(out.code, union);
  }

  private literal(expr: TExpr): TExpr {
    return this.lit.literal(expr);
  }

  // ---- typed values

  /** The expression as a value of an IR type. */
  coerce(source: TExpr, type: TypeNode): string {
    const expr = this.literal(source);
    if (type.kind === "primitive" && (type.name === "bytes" || type.name === "stream")) {
      const out = this.expr(expr);
      if (out.tv.k !== "bytes") return this.fail(expr.line, `${type.name} values must be bytes, e.g. new TextEncoder().encode("…")`);
      return out.code;
    }
    if (this.lit.isJson(expr) && type.kind === "primitive") return this.primitive(expr, type.name);
    if (this.lit.isJson(expr) && type.kind === "enum") {
      const value = this.lit.jsonValue(expr);
      return typeof value === "string" ? this.d.string(value) : this.fail(expr.line, `${JSON.stringify(value)} is not an enum value`);
    }
    if (expr.kind === "object" || expr.kind === "array" || this.lit.isJson(expr)) {
      this.check(expr, type);
      return this.d.decodeAs(type, this.rawJson(expr));
    }
    return this.expr(expr).code;
  }

  /** A value written as a literal must fit the declared type, as the Python and Java translators insist. */
  private check(expr: TExpr, type: TypeNode): void {
    const value = this.literal(expr);
    if (type.kind === "list") {
      if (value.kind !== "array") this.fail(value.line, "expected an array");
      else value.items.forEach((item) => this.check(item, type.item));
    } else if (type.kind === "map") {
      if (value.kind !== "object") this.fail(value.line, "expected an object");
      else this.lit.keyed(value).forEach((entry) => this.check(entry.value, type.value));
    } else if (type.kind === "ref") {
      const named = this.named(type.name);
      if (named?.type.kind === "object") this.checkFields(value, named.name, named.type.fields);
      else if (named?.type.kind === "union") this.checkUnion(value, named.name, named.type.discriminator, named.type.variants);
    } else if (type.kind === "primitive" && this.lit.isJson(value)) {
      this.primitive(value, type.name);
    }
  }

  private checkFields(expr: TExpr, owner: string, fields: readonly { readonly name: string; readonly type: TypeNode; readonly nullable?: boolean }[]): void {
    if (expr.kind !== "object") return;
    if (expr.entries.some((entry) => "spread" in entry)) return;
    this.lit.keyed(expr).forEach((entry) => {
      const field = fields.find((candidate) => candidate.name === entry.key);
      if (field === undefined) this.fail(entry.value.line, `${entry.key} is not a field of ${owner}`);
      else if (!(field.nullable === true && this.literal(entry.value).kind === "null")) this.check(entry.value, field.type);
    });
  }

  private checkUnion(expr: TExpr, owner: string, discriminator: string, variants: readonly { readonly tag: string; readonly type: string }[]): void {
    if (expr.kind !== "object" || expr.entries.some((entry) => "spread" in entry)) return;
    const entries = this.lit.keyed(expr);
    const tag = entries.find((entry) => entry.key === discriminator)?.value;
    if (tag === undefined) this.fail(expr.line, `${owner} needs a "${discriminator}"`);
    const variant = variants.find((candidate) => tag?.kind === "string" && candidate.tag === tag.value);
    // A tag this SDK version does not know is a legitimate server answer: the decoder keeps it as an unknown variant.
    const fields = this.named(variant?.type ?? "")?.type;
    if (fields?.kind === "object") this.checkFields({ ...expr, entries: entries.filter((entry) => entry.key !== discriminator) }, variant?.type ?? owner, fields.fields);
  }

  private primitive(expr: TExpr, name: string): string {
    const value = this.lit.jsonValue(expr);
    const numeric = name === "int" || name === "number";
    const kindOk = numeric ? typeof value === "number" : name === "bool" ? typeof value === "boolean" : name === "decimal" ? typeof value === "string" || typeof value === "number" : typeof value === "string";
    if (!kindOk) return this.fail(expr.line, `${JSON.stringify(value)} is not a ${name}`);
    if (name === "int" && !Number.isInteger(value)) return this.fail(expr.line, `${String(value)} is not an int`);
    if (name === "bytes" || name === "stream") return this.fail(expr.line, "bytes and streams are not supported in transpiled tests");
    return this.d.primitive(name, value);
  }

  // ---- expressions

  expr(expr: TExpr): Out {
    switch (expr.kind) {
      case "number":
        return { code: Number.isInteger(expr.value) ? this.d.int(expr.text) : this.d.float(expr.text), tv: { k: "number" } };
      case "string":
        return { code: this.d.string(expr.value), tv: { k: "string" } };
      case "boolean":
        return { code: this.d.bool(expr.value), tv: { k: "boolean" } };
      case "null":
        return this.fail(expr.line, "null is only supported as a JSON value, a returns() argument or in a comparison");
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
        if (left.tv.k === "optString" && right.tv.k === "string") return { code: this.d.orElse(left.code, right.code), tv: { k: "string" } };
        if (left.tv.k === "string" || left.tv.k === "number" || left.tv.k === "boolean") return left;
        return this.fail(expr.line, `?? is only supported on strings and header reads in ${this.d.language} tests: their values are typed`);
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
      return { code: this.d.bytes(items.items.map((item) => Number(this.lit.jsonValue(item)))), tv: { k: "bytes" } };
    }
    return this.fail(expr.line, `new ${expr.name} is not supported in tests; TextEncoder, TextDecoder and Uint8Array are`);
  }

  private name(expr: Extract<TExpr, { kind: "name" }>): Out {
    const local = this.vars.get(expr.name);
    if (local !== undefined) return local;
    const constant = this.file.constants.get(expr.name);
    if (constant !== undefined) return this.expr(constant);
    if (expr.name === "assert") return { code: "", tv: { k: "assert" } };
    if (expr.name === "JSON") return { code: "", tv: { k: "json" } };
    const imported = this.file.imports.get(expr.name);
    if (imported === "examples") return { code: "", tv: { k: "examples" } };
    if (imported !== undefined) {
      const builtins: Readonly<Record<string, ErrorClass["kind"]>> = { ApiError: "api", DecodeError: "decode", TransportError: "transport" };
      const kind = builtins[imported];
      if (kind !== undefined) return { code: "", tv: { k: "errorClass", cls: { ts: imported, kind, name: "" } } };
      const error = this.ir.operations.flatMap((operation) => operation.errors).find((candidate) => tsErrorClass(candidate.name) === imported);
      if (error !== undefined) return { code: "", tv: { k: "errorClass", cls: { ts: imported, kind: "declared", name: error.name } } };
    }
    return this.fail(expr.line, `${expr.name} is not available in transpiled tests`);
  }

  private member(expr: Extract<TExpr, { kind: "member" }>): Out {
    const object = this.expr(expr.object);
    const { tv, code } = object;
    const name = expr.name;
    const method = (on: TV): Out => ({ code, tv: { k: "method", name, on } });
    switch (tv.k) {
      case "client":
        if (name === "raw") return { code: this.d.rawClient(code), tv: { k: "rawClient" } };
        return { code, tv: { k: "clientOp", op: this.operation(name, expr.line), raw: false } };
      case "rawClient":
        return { code, tv: { k: "clientOp", op: this.operation(name, expr.line), raw: true } };
      case "mock":
        if (name === "clock") return { code: this.d.mockClock(code), tv: { k: "clock" } };
        if (name === "events") return { code: this.d.mockEvents(code), tv: { k: "events" } };
        if (name === "transport") return this.fail(expr.line, "mock.transport is not supported in transpiled tests");
        return { code: this.d.mockOp(code, this.operation(name, expr.line)), tv: { k: "opMock", op: this.operation(name, expr.line) } };
      case "opMock":
        if (name === "then") return { code: this.d.then(code), tv };
        if (name === "calls") return { code: this.d.calls(code), tv: { k: "calls" } };
        if (name === "returns" || name === "fails") return method(tv);
        return this.fail(expr.line, `mock operations have no ${name} in transpiled tests`);
      case "calls":
      case "events":
        if (name === "length") return { code: this.d.length(code), tv: { k: "number" } };
        if (name === "map" || name === "at") return method(tv);
        return this.fail(expr.line, `${name} is not supported on a list here`);
      case "json":
      case "textEncoder":
      case "textDecoder": {
        const allowed = { json: "parse", textEncoder: "encode", textDecoder: "decode" }[tv.k];
        if (name === allowed) return method(tv);
        return this.fail(expr.line, `${tv.k === "json" ? "JSON" : tv.k === "textEncoder" ? "TextEncoder" : "TextDecoder"} has ${allowed}(), not ${name}`);
      }
      case "error": {
        const read = this.d.errorField(code, tv.cls, name as ErrorField);
        if (read === undefined) return this.fail(expr.line, `errors have status, body, retryable, name, requestId and message (on HTTP errors), not ${name}`, "SL-S004");
        const kind = name === "retryable" ? "boolean" : name === "status" ? "number" : name === "body" ? "json" : "string";
        return { code: read, tv: { k: kind } };
      }
      case "request":
        if (name === "body") return { code: this.d.requestField(code, "body"), tv: { k: "bytes" } };
        if (name === "header") return method(tv);
        if (name === "url" || name === "method") return { code: this.d.requestField(code, name), tv: { k: "string" } };
        return this.fail(expr.line, `a recorded request has no ${name} in transpiled tests`);
      case "clock":
        if (name === "now") return method(tv);
        return this.fail(expr.line, `the clock has no ${name}`);
      case "event":
        if (name === "name") return { code: this.d.eventField(code, "name"), tv: { k: "string" } };
        if (name === "fields") return { code: this.d.eventField(code, "fields"), tv: { k: "json" } };
        return this.fail(expr.line, `an event has name and fields, not ${name}`);
      case "raw":
        if (name === "data") return { code: this.d.rawField(code, tv.op, "data"), tv: { k: "value", type: tv.op.returns } };
        if (name === "response") return { code: this.d.rawField(code, tv.op, "response"), tv: { k: "response" } };
        return this.fail(expr.line, `a raw result has data and response, not ${name}`);
      case "response":
        if (name === "status") return { code: this.d.responseField(code, "status"), tv: { k: "number" } };
        if (name === "header") return method(tv);
        return this.fail(expr.line, `a response has no ${name} in transpiled tests`);
      case "examples": {
        const named = this.named(name);
        if (named === undefined) return this.fail(expr.line, `examples.${name} does not exist`);
        return { code: "", tv: { k: "example", type: named } };
      }
      case "value":
        return this.valueMember(expr, object, name);
      default:
        return this.fail(expr.line, `${name} is not supported here`);
    }
  }

  private valueMember(expr: TExpr, object: Out, name: string): Out {
    const type = object.tv.k === "value" ? object.tv.type : undefined;
    if (type?.kind === "list" && name === "length") return { code: this.d.length(object.code), tv: { k: "number" } };
    if (type?.kind === "list" && (name === "map" || name === "at")) return { code: object.code, tv: { k: "method", name, on: object.tv } };
    const named = type?.kind === "ref" ? this.named(type.name) : undefined;
    if (named?.type.kind !== "object") return this.fail(expr.line, `reading ${name} needs a model value`);
    const field = named.type.fields.find((candidate) => candidate.name === name);
    if (field === undefined) return this.fail(expr.line, `${named.name} has no field ${name}`);
    return { code: this.d.modelField(object.code, named, field), tv: { k: "value", type: field.type } };
  }

  private index(expr: Extract<TExpr, { kind: "index" }>): Out {
    const object = this.expr(expr.object);
    if (expr.index.kind !== "number" || !Number.isInteger(expr.index.value)) return this.fail(expr.line, "indexes must be integer literals");
    const at = (tv: TV): Out => ({ code: this.d.at(object.code, Number(expr.index.kind === "number" ? expr.index.value : 0)), tv });
    if (object.tv.k === "calls") return at({ k: "request" });
    if (object.tv.k === "events") return at({ k: "event" });
    if (object.tv.k === "value" && object.tv.type?.kind === "list") return at({ k: "value", type: object.tv.type.item });
    return this.fail(expr.line, "indexing is supported on calls, events and lists");
  }

  /** list.map((x) => …) and list.at(i) on calls, events and list values. */
  private listMethod(expr: Extract<TExpr, { kind: "call" }>, list: Out, name: string): Out {
    const itemType = list.tv.k === "value" && list.tv.type?.kind === "list" ? list.tv.type.item : undefined;
    const element: TV = list.tv.k === "calls" ? { k: "request" } : list.tv.k === "events" ? { k: "event" } : { k: "value", type: itemType };
    const [arg] = expr.args;
    if (name === "at") {
      if (arg === undefined || (arg.kind !== "number" && !(arg.kind === "unary" && arg.value.kind === "number"))) return this.fail(expr.line, "at(i) needs a number literal");
      return { code: this.d.at(list.code, Number(this.lit.jsonValue(arg))), tv: element };
    }
    if (arg?.kind !== "arrow" || arg.params.length !== 1) return this.fail(expr.line, "map needs (item) => expression");
    const param = arg.params[0] ?? "item";
    const local = this.d.local(param);
    const saved = this.vars.get(param);
    this.vars.set(param, { code: local, tv: element });
    const body = this.expr(arg.body);
    const plain = this.plainOf(body);
    if (saved === undefined) this.vars.delete(param);
    else this.vars.set(param, saved);
    const kind: ElementKind = list.tv.k === "calls" ? "request" : list.tv.k === "events" ? "event" : "value";
    const code = this.d.map(list.code, local, kind, itemType, plain);
    return code === undefined ? this.fail(expr.line, `list.map on these values is not supported in ${this.d.language} tests`) : { code, tv: { k: "value", type: undefined } };
  }

  private clientCall(expr: Extract<TExpr, { kind: "call" }>, callee: Out & { tv: Extract<TV, { k: "clientOp" }> }, mode: "value" | "call"): Out {
    const op = callee.tv.op;
    if (op.events !== undefined) return this.fail(expr.line, `${op.name} is an event stream, which transpiled tests do not read`);
    const argument = expr.args[0] === undefined ? undefined : this.literal(expr.args[0]);
    if (argument !== undefined && argument.kind !== "object") return this.fail(expr.line, "pass operation arguments as an object literal");
    const given = new Map((argument === undefined ? [] : this.lit.keyed(argument)).map((entry) => [entry.key, entry.value] as const));
    for (const key of given.keys()) {
      if (key !== "body" && !op.params.some((param) => param.name === key)) return this.fail(expr.line, `${op.name} has no parameter ${key}`);
    }
    const positional = op.params.filter((param) => param.in === "path").map((param) => {
      const value = given.get(param.name);
      return value === undefined ? this.fail(expr.line, `${op.name} needs ${param.name}`) : this.coerce(value, param.type);
    });
    const body = given.get("body");
    if (op.body !== undefined) {
      if (op.body.kind === "primitive" && op.body.name === "multipart") return this.fail(expr.line, "multipart bodies are not supported in transpiled tests");
      if (body === undefined) return this.fail(expr.line, `${op.name} needs a body`);
      const stream = op.body.kind === "primitive" && (op.body.name === "bytes" || op.body.name === "stream");
      const code = this.coerce(body, op.body);
      positional.push(stream ? this.d.bytesBody(code, op.body.kind === "primitive" && op.body.name === "stream") : code);
    }
    const params = op.params.flatMap((param) => {
      const value = param.in === "path" ? undefined : given.get(param.name);
      return value === undefined ? [] : [{ param, code: this.coerce(value, param.type) }];
    });
    const call: Invocation = { receiver: callee.code, op, raw: callee.tv.raw, positional, params, needsParams: op.params.some((param) => param.in !== "path") };
    const code = this.d.invoke(call, mode);
    if (mode === "call") return { code, tv: { k: "literal" } };
    const bytes = op.returns?.kind === "primitive" && (op.returns.name === "bytes" || op.returns.name === "stream");
    const streamed = !callee.tv.raw && op.returns?.kind === "primitive" && op.returns.name === "stream" && this.d.streamResult !== undefined;
    return { code: streamed ? (this.d.streamResult?.(code) ?? code) : code, tv: callee.tv.raw ? { k: "raw", op } : op.returns === undefined ? { k: "null" } : bytes ? { k: "bytes" } : { k: "value", type: op.returns } };
  }

  private call(expr: Extract<TExpr, { kind: "call" }>): Out {
    const errorMode = this.expectError;
    this.expectError = false;
    const callee = this.expr(expr.callee);
    const tv = callee.tv;
    if (tv.k === "clientOp") return this.clientCall(expr, { ...callee, tv }, errorMode ? "call" : "value");
    if (errorMode) return this.fail(expr.line, "assert.rejects needs a call of an SDK operation", "SL-S004");
    if (tv.k === "example") return this.example(expr, tv.type);
    if (tv.k !== "method") return this.fail(expr.line, "this call is not supported in transpiled tests");
    const on = tv.on;
    if (tv.name === "map" || tv.name === "at") return this.listMethod(expr, { code: callee.code, tv: on }, tv.name);
    const [first] = expr.args;
    if (on.k === "json" && first !== undefined) return { code: this.d.parseCode(this.expr(first).code), tv: { k: "json" } };
    if (on.k === "textEncoder" && first !== undefined) return { code: this.d.utf8(this.expr(first).code), tv: { k: "bytes" } };
    if (on.k === "textDecoder" && first !== undefined) return { code: this.d.text(this.expr(first).code), tv: { k: "string" } };
    if (on.k === "opMock" && tv.name === "returns") return { code: this.returns(expr, callee.code, on.op), tv: on };
    if (on.k === "opMock" && tv.name === "fails") {
      const [status, body] = expr.args;
      if (status?.kind !== "number") return this.fail(expr.line, "fails(status) needs a number literal");
      return { code: this.d.fails(callee.code, status.value, body === undefined ? undefined : this.rawJson(body)), tv: on };
    }
    if ((on.k === "request" || on.k === "response") && tv.name === "header") {
      const [name] = expr.args;
      if (name === undefined) return this.fail(expr.line, "header(name) needs a name");
      return { code: this.d.header(callee.code, this.expr(name).code), tv: { k: "optString" } };
    }
    if (on.k === "clock" && tv.name === "now") return { code: this.d.now(callee.code), tv: { k: "number" } };
    return this.fail(expr.line, `${tv.name}(…) is not supported in transpiled tests`);
  }

  private returns(expr: Extract<TExpr, { kind: "call" }>, mock: string, op: Operation): string {
    const value = expr.args[0];
    const literal = value === undefined ? undefined : this.literal(value);
    if (op.returns === undefined) {
      if (literal !== undefined && literal.kind !== "null") return this.fail(expr.line, `${op.name} has no result: returns() takes undefined`, "SL-S004");
      return this.d.returns(mock, "nothing", "");
    }
    if (value === undefined || literal?.kind === "null") return this.fail(expr.line, `${op.name} returns a value: returns(null) cannot be written in a typed language`, "SL-S004");
    const bytes = op.returns.kind === "primitive" && (op.returns.name === "bytes" || op.returns.name === "stream");
    return this.d.returns(mock, bytes ? "bytes" : "typed", this.coerce(value, op.returns));
  }

  private example(expr: Extract<TExpr, { kind: "call" }>, named: NamedType): Out {
    const type: TypeNode = { kind: "ref", name: named.name };
    const base = this.d.example(named);
    const overrides = expr.args[0] === undefined ? undefined : this.literal(expr.args[0]);
    if (overrides === undefined) return { code: base, tv: { k: "value", type } };
    if (named.type.kind !== "object") return this.fail(expr.line, `examples.${named.name} takes no overrides`);
    if (overrides.kind !== "object") return this.fail(expr.line, "example overrides must be an object literal");
    this.checkFields(overrides, named.name, named.type.fields);
    return { code: this.d.decodeAs(type, this.d.jsonSpread(this.d.plain(base), this.rawJson(overrides))), tv: { k: "value", type } };
  }

  // ---- statements

  /** Lines of one statement. */
  statement(statement: TStmt): string[] {
    this.line = statement.line;
    switch (statement.kind) {
      case "mockClient":
        return this.mockClient(statement);
      case "const": {
        const out = this.expr(statement.value);
        const name = this.d.local(statement.name);
        this.vars.set(statement.name, { code: name, tv: out.tv.k === "literal" ? { k: "value", type: undefined } : out.tv });
        return this.d.declare(name, out.code);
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
    const settings = (config === undefined ? [] : this.lit.keyed(config)).map((entry) => {
      const field = fields.find((candidate) => candidate.name === entry.key);
      if (field === undefined) return this.fail(entry.value.line, `${entry.key} is not a client option`, "SL-S002");
      if (field.nullable) return this.fail(entry.value.line, `${entry.key} is nullable, which transpiled tests cannot set`, "SL-S002");
      return { name: field.name, code: this.coerce(entry.value, field.type), optional: field.optional };
    });
    this.vars.set("client", { code: "client", tv: { k: "client" } });
    this.vars.set("mock", { code: "mock", tv: { k: "mock" } });
    return this.d.mockClient(settings);
  }

  private expressionStatement(value: TExpr): string[] {
    const call = value.kind === "await" ? value.value : value;
    if (call.kind === "call" && call.callee.kind === "member" && call.callee.object.kind === "name" && call.callee.object.name === "assert" && !this.vars.has("assert")) {
      return this.assertion(call.callee.name, call.args, call.line);
    }
    return this.d.statement(this.expr(value).code);
  }

  private errorClass(expr: TExpr, line: number): ErrorClass {
    const out = this.expr(expr);
    return out.tv.k === "errorClass" ? out.tv.cls : this.fail(line, "expected an error class imported from the SDK", "SL-S004");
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
        if (left.tv.k === "bytes") return [this.d.assertBytes(left.code, this.bytesOf(second, line), negate)];
        return [this.d.assertJson(this.plainOf(left), this.rawJson(second), negate)];
      }
      case "match": {
        if (first === undefined || second?.kind !== "regex") return this.fail(line, "assert.match needs a value and a regular expression literal", "SL-S004");
        if (/[^i]/.test(second.flags)) return this.fail(line, `regular expression flags other than i are not supported (/${second.pattern}/${second.flags})`, "SL-S004");
        const code = this.d.assertMatch(this.expr(first).code, second.pattern, second.flags.includes("i"));
        return [code ?? this.fail(line, `the regular expression /${second.pattern}/ is not supported in ${this.d.language} tests`, "SL-S004")];
      }
      case "ok": {
        if (first?.kind === "instanceof") return [this.d.assertInstance(this.expr(first.value).code, this.errorClass(first.type, line))];
        if (first?.kind !== "binary") return this.fail(line, "assert.ok is supported for a === b, a !== b and x instanceof ErrorClass", "SL-S004");
        const same = this.d.jsonSame(this.plainOf(this.expr(first.left)), this.rawJson(first.right));
        return [this.d.assertCondition(first.op === "===" ? same : this.d.not(same), "assert.ok")];
      }
      case "rejects":
      case "throws":
        return this.rejection(name, first, second, line);
      default:
        return this.fail(line, `assert.${name} is not supported in transpiled tests`, "SL-S004");
    }
  }

  private bytesOf(expr: TExpr, line: number): string {
    const out = this.expr(expr);
    return out.tv.k === "bytes" ? out.code : this.fail(line, "bytes compare with bytes", "SL-S004");
  }

  private rejection(name: string, first: TExpr | undefined, second: TExpr | undefined, line: number): string[] {
    if (first === undefined || second === undefined) return this.fail(line, `assert.${name} needs a call and an error class`, "SL-S004");
    const action = name === "throws" ? (first.kind === "arrow" ? first.body : this.fail(line, "assert.throws needs () => …", "SL-S004")) : first;
    if (name === "throws") {
      const cls = this.errorClass(second, line);
      return this.d.throws(this.expr(action).code, cls);
    }
    this.expectError = true;
    const call = this.expr(action);
    this.expectError = false;
    const invocation = this.invocationOf(action);
    if (second.kind === "block") return this.rejectsWith(call.code, invocation, second, line);
    if (second.kind === "arrow") return this.rejectsWith(call.code, invocation, { kind: "block", line: second.line, params: second.params, statements: conjuncts(second.body) }, line);
    return this.d.rejects(call.code, invocation, this.errorClass(second, line), undefined, []);
  }

  private invocationOf(expr: TExpr): { readonly op: Operation; readonly raw: boolean } | undefined {
    const call = expr.kind === "await" ? expr.value : expr;
    if (call.kind !== "call" || call.callee.kind !== "member") return undefined;
    const op = this.ir.operations.find((candidate) => candidate.name === (call.callee as Extract<TExpr, { kind: "member" }>).name);
    const raw = call.callee.object.kind === "member" && call.callee.object.name === "raw";
    return op === undefined ? undefined : { op, raw };
  }

  /** assert.rejects(call, (error) => { assert…; return true; }): the error is caught, then checked. */
  private rejectsWith(call: string, invocation: { readonly op: Operation; readonly raw: boolean } | undefined, check: Extract<TExpr, { kind: "block" }>, line: number): string[] {
    const param = check.params[0];
    if (param === undefined) return this.fail(line, "the check needs the error as its parameter", "SL-S004");
    const instance = check.statements.flatMap((statement) => {
      const value = statement.kind === "expression" ? statement.value : undefined;
      const arg = value?.kind === "call" ? value.args[0] : undefined;
      return arg?.kind === "instanceof" && arg.value.kind === "name" && arg.value.name === param ? [this.errorClass(arg.type, line)] : [];
    })[0];
    const cls = instance ?? { ts: "ApiError", kind: "api" as const, name: "" };
    const local = this.d.local(param);
    this.vars.set(param, { code: local, tv: { k: "error", cls } });
    const body = check.statements.flatMap((statement) => this.statement(statement));
    this.vars.delete(param);
    return this.d.rejects(call, invocation, instance, local, body);
  }
}

/** Translates every test of a file it can, for one dialect; the rest are listed with the rule they break. */
export function translateTyped(ir: Ir, file: TestFile, dialect: Dialect): { readonly path: string; readonly code: string; readonly translated: string[]; readonly skipped: { name: string; reason: string }[] } {
  const engine = new Engine(ir, file, dialect);
  const base = file.file.replace(/^.*\//, "").replace(/\.test\.ts$/, "").replace(/\.ts$/, "");
  const tests: { name: string; lines: string[] }[] = [];
  const translated: string[] = [];
  const skipped: { name: string; reason: string }[] = [];
  for (const testCase of file.tests) {
    if (!Array.isArray(testCase.body)) {
      skipped.push({ name: testCase.name, reason: (testCase.body as { skipped: string }).skipped });
      continue;
    }
    engine.resetVars();
    try {
      tests.push({ name: testCase.name, lines: (testCase.body as readonly TStmt[]).flatMap((statement) => engine.statement(statement)) });
      translated.push(testCase.name);
    } catch (error: unknown) {
      if (!(error instanceof TranspileError)) throw error;
      skipped.push({ name: testCase.name, reason: error.message });
    }
  }
  const header = `Transpiled by sdkloom from ${file.file}. Do not edit: change the TypeScript test instead.`;
  return { path: dialect.path(base), code: dialect.file(header, base, tests), translated, skipped };
}
