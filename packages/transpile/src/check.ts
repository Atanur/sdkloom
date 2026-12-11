// Type-checks a middleware against the subset rules and records what every expression is, for the emitters.

import type { Field, LogicFunction, TypeNode } from "@sdkloom/ir";
import type { Expr, MiddlewareFunction, Stmt } from "./ast.ts";
import { TranspileError } from "./errors.ts";
import { LIST_METHODS, LIST_METHOD_NAMES, listProblem, STRING_METHODS, STRING_METHOD_NAMES } from "./check-methods.ts";

export type Base = "int" | "float" | "string" | "boolean" | "request" | "response" | "json" | "map" | "list" | "null" | "void" | "error" | "next" | "ctx" | "input";

export interface Type {
  readonly base: Base;
  /** May be null/undefined at run time. */
  readonly nullable: boolean;
  /** A list known to hold only strings (from split, toSorted or an array literal of strings): `for … of` gives strings. */
  readonly element?: "string";
}

/** What a call or member read means; emitters translate these instead of re-deriving them. */
export type Builtin =
  | "next"
  | "req.method" | "req.url" | "req.header" | "req.withHeader" | "req.withoutHeader" | "req.withUrl" | "req.withBody" | "req.text"
  | "res.status" | "res.header" | "res.text" | "res.json"
  | "ctx.config" | "ctx.operation.name" | "ctx.operation.method" | "ctx.operation.path" | "ctx.sdk.name" | "ctx.sdk.version" | "ctx.sdk.language"
  | "ctx.clock.now" | "ctx.clock.sleep" | "ctx.state.get" | "ctx.state.set" | "ctx.state.setIfAbsent" | "ctx.state.delete" | "ctx.state.deleteIf" | "ctx.emit" | "ctx.request" | "ctx.send"
  | "input" | "logic" | "json.get" | "error.message"
  | "Math.min" | "Math.max" | "Math.floor" | "Math.ceil" | "Math.abs" | "Math.random" | "String" | "Number" | "btoa" | "encodeURIComponent"
  | "randomUUID" | "hmacSha256Hex" | "hmacSha256Base64" | "JSON.parse"
  | "string.split" | "string.startsWith" | "string.endsWith" | "string.includes" | "string.indexOf" | "string.slice" | "string.toLowerCase"
  | "string.toUpperCase" | "string.trim" | "string.replace" | "string.replaceAll" | "string.length"
  | "list.join" | "list.toSorted" | "list.length";

export interface Checked {
  readonly fn: MiddlewareFunction;
  readonly types: ReadonlyMap<Expr, Type>;
  /** Builtin behind a call (keyed by the call) or a member read (keyed by the member expression). */
  readonly builtins: ReadonlyMap<Expr, Builtin>;
  /** Config field behind each ctx.config.<field> read. */
  readonly configFields: ReadonlyMap<Expr, Field>;
  /** Type of every declared variable, keyed by its declaration (let/for-of/catch). */
  readonly declarations: ReadonlyMap<Stmt, Type>;
  /** The project's logic function behind each call of one (keyed by the call). */
  readonly logicCalls: ReadonlyMap<Expr, LogicFunction>;
  /** A logic function's inputs (its parameters, in order) and declared result; undefined for middleware. */
  readonly logic?: { readonly input: readonly Field[]; readonly returns: Type };
}

const t = (base: Base, nullable = false): Type => ({ base, nullable });

/** Argument positions that take a string; a JSON value passed there is converted like String(value) in every target. */
export const STRING_PARAMS: Readonly<Partial<Record<Builtin, readonly number[]>>> = {
  "req.header": [0], "req.withHeader": [0, 1], "req.withoutHeader": [0], "req.withUrl": [0], "res.header": [0], "ctx.request": [0, 1],
  "ctx.state.get": [0], "ctx.state.set": [0], "ctx.state.setIfAbsent": [0], "ctx.state.delete": [0], "ctx.state.deleteIf": [0, 1], "ctx.emit": [0], Number: [0], btoa: [0],
  "req.withBody": [0], encodeURIComponent: [0], hmacSha256Hex: [0, 1], hmacSha256Base64: [0, 1], "JSON.parse": [0],
};
const ASYNC: ReadonlySet<Builtin> = new Set(["next", "ctx.send", "ctx.clock.sleep", "res.text", "res.json"]);
const DESCRIBE: Readonly<Record<Base, string>> = {
  int: "a number", float: "a number", string: "a string", boolean: "a boolean", request: "a request", response: "a response", json: "a JSON value",
  map: "an object", list: "an array", null: "undefined", void: "nothing", error: "an error", next: "next", ctx: "ctx", input: "input",
};

const isNumber = (type: Type): boolean => type.base === "int" || type.base === "float";

/** The inputs of a checked logic call, in the called function's order, with the expression given for each. */
export function logicArgs(checked: Checked, expr: Extract<Expr, { kind: "call" }>): { readonly field: Field; readonly type: Type; readonly value: Expr }[] {
  const logic = checked.logicCalls.get(expr);
  const arg = expr.args[0];
  if (logic === undefined || arg?.kind !== "object") throw new Error(`internal: unchecked logic call at line ${expr.line}`);
  return logic.input.map((field) => {
    const value = arg.entries.find((entry) => entry.key === field.name)?.value;
    if (value === undefined) throw new Error(`internal: missing input ${field.name} at line ${expr.line}`);
    return { field, type: inputType(field), value };
  });
}

/** The type a logic input has as a parameter. */
export function inputType(field: Field): Type {
  return configType(field.type, field.optional, field.nullable);
}

function configType(node: TypeNode, optional: boolean, nullable: boolean): Type {
  const absent = optional || nullable;
  if (node.kind === "enum") return t("string", absent);
  if (node.kind !== "primitive") return t("json", absent);
  switch (node.name) {
    case "int":
      return t("int", absent);
    case "number":
      return t("float", absent);
    case "bool":
      return t("boolean", absent);
    default:
      return t("string", absent);
  }
}

interface Variable {
  readonly type: Type;
  readonly constant: boolean;
}

class Checker {
  readonly types = new Map<Expr, Type>();
  readonly builtins = new Map<Expr, Builtin>();
  readonly configFields = new Map<Expr, Field>();
  readonly declarations = new Map<Stmt, Type>();
  private scopes: Map<string, Variable>[] = [];
  /** Every name declared so far, in any scope: C# forbids reusing a name a closed block declared. */
  private readonly declared = new Set<string>();
  /** Inside a try block a handed-back promise escapes the catch in JavaScript but not in Python or Java. */
  private tryDepth = 0;
  private readonly fn: MiddlewareFunction;
  private readonly config: readonly Field[];
  private readonly returns: Type | undefined;
  private readonly functions: readonly LogicFunction[];
  /** Logic functions listed at or after this one: calling them could recurse. */
  private readonly later: readonly string[];
  readonly logicCalls = new Map<Expr, LogicFunction>();

  constructor(fn: MiddlewareFunction, config: readonly Field[], functions: readonly LogicFunction[], returns?: Type, later: readonly string[] = []) {
    this.fn = fn;
    this.config = config;
    this.functions = functions;
    this.later = later;
    this.returns = returns;
  }

  fail(line: number, message: string, rule?: string): never {
    throw new TranspileError(this.fn.name, line, message, rule);
  }

  run(): Checked {
    const [req, next, ctx] = this.fn.params;
    this.scopes = this.fn.logic
      ? [new Map([[req, { type: t("input"), constant: true }]])]
      : [new Map([[req, { type: t("request"), constant: true }], [next, { type: t("next"), constant: true }], [ctx, { type: t("ctx"), constant: true }]])];
    this.block(this.fn.body);
    if (!this.terminates(this.fn.body)) this.fail(1, "every path must end with return or throw", "SL-T003");
    const checked = { fn: this.fn, types: this.types, builtins: this.builtins, configFields: this.configFields, declarations: this.declarations, logicCalls: this.logicCalls };
    return this.returns === undefined ? checked : { ...checked, logic: { input: this.config, returns: this.returns } };
  }

  // ---- scopes

  private lookup(name: string): Variable | undefined {
    for (let index = this.scopes.length - 1; index >= 0; index -= 1) {
      const found = this.scopes[index]?.get(name);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  private define(line: number, name: string, type: Type, constant: boolean): void {
    if (this.lookup(name) !== undefined || this.declared.has(name)) this.fail(line, `${name} is already declared in this middleware; use another name`, "SL-T004");
    // Inputs become the parameters of the generated function, which Java, Go and C# do not let a local shadow.
    if (this.fn.logic && this.config.some((field) => field.name === name)) this.fail(line, `${name} is an input of this logic function; read it as ${this.fn.params[0]}.${name} or use another name`, "SL-L004");
    this.declared.add(name);
    this.scopes[this.scopes.length - 1]?.set(name, { type, constant });
  }

  private scoped(statements: readonly Stmt[], define?: () => void): void {
    this.scopes.push(new Map());
    define?.();
    this.block(statements);
    this.scopes.pop();
  }

  // ---- statements

  private terminates(statements: readonly Stmt[]): boolean {
    const last = statements[statements.length - 1];
    if (last === undefined) return false;
    if (last.kind === "return" || last.kind === "throw") return true;
    if (last.kind === "if") return last.otherwise !== undefined && this.terminates(last.then) && this.terminates(last.otherwise);
    if (last.kind === "try") return this.terminates(last.body) && this.terminates(last.handler);
    return false;
  }

  private block(statements: readonly Stmt[]): void {
    statements.forEach((statement) => this.statement(statement));
  }

  private condition(expr: Expr): void {
    const type = this.expr(expr);
    if (type.base !== "boolean" || type.nullable) this.fail(expr.line, `conditions must be booleans; this is ${DESCRIBE[type.base]}`, "SL-T005");
  }

  private statement(statement: Stmt): void {
    switch (statement.kind) {
      case "let": {
        const type = this.expr(statement.init);
        if (type.base === "null") this.fail(statement.line, "null and undefined are not initializers on their own", "SL-T004");
        if (type.base === "void") this.fail(statement.line, "this call returns nothing", "SL-T004");
        this.declarations.set(statement, type);
        this.define(statement.line, statement.name, type, statement.constant);
        return;
      }
      case "assign":
        return this.assign(statement);
      case "if":
        this.condition(statement.test);
        this.scoped(statement.then);
        if (statement.otherwise !== undefined) this.scoped(statement.otherwise);
        return;
      case "for":
        this.scopes.push(new Map());
        if (statement.init !== undefined) this.statement(statement.init);
        this.condition(statement.test);
        this.scoped(statement.body);
        if (statement.update !== undefined) this.statement(statement.update);
        this.scopes.pop();
        return;
      case "forOf": {
        const iterable = this.expr(statement.iterable);
        if (iterable.base !== "list" && iterable.base !== "json") this.fail(statement.line, `for … of needs an array; this is ${DESCRIBE[iterable.base]}`, "SL-T002");
        const item = iterable.element === "string" ? t("string") : t("json", true);
        this.declarations.set(statement, item);
        this.scoped(statement.body, () => this.define(statement.line, statement.name, item, true));
        return;
      }
      case "while":
        this.condition(statement.test);
        this.scoped(statement.body);
        return;
      case "break":
        return;
      case "return": {
        // `return next(req)` hands back the promise, which is the same as awaiting it.
        const value = statement.value;
        const handedBack = value.kind === "call" && ["next", "ctx.send"].includes(this.peekBuiltin(value));
        if (handedBack && this.tryDepth > 0) this.fail(statement.line, "inside try, write `return await …` so the catch sees its errors in every language", "SL-T012");
        if (this.returns !== undefined) {
          const result = this.expr(value);
          const expected = this.returns;
          const fits = !result.nullable && (result.base === expected.base || (result.base === "int" && expected.base === "float"));
          const describe = (type: Type): string => (type.base === "int" ? "an integer" : type.base === "float" ? "a number that may have a fraction" : DESCRIBE[type.base]);
          const hint = expected.base === "int" && result.base === "float" ? " (Math.floor or Math.ceil makes an integer)" : "";
          if (!fits) this.fail(statement.line, `this logic function returns ${describe(expected)}; this is ${result.nullable ? "possibly undefined" : describe(result)}${hint}`, "SL-L002");
          return;
        }
        const type = handedBack ? this.callType(value) : this.expr(statement.value);
        if (type.base !== "response") this.fail(statement.line, `a middleware returns a response; this is ${DESCRIBE[type.base]}`, "SL-T003");
        return;
      }
      case "throw": {
        const type = this.expr(statement.message);
        if (type.base !== "string") this.fail(statement.line, "the error message must be a string", "SL-T002");
        return;
      }
      case "try":
        this.tryDepth += 1;
        this.scoped(statement.body);
        this.tryDepth -= 1;
        this.declarations.set(statement, t("error"));
        this.scoped(statement.handler, () => this.define(statement.line, statement.param, t("error"), true));
        return;
      case "expression": {
        const value = statement.value;
        const call = value.kind === "await" ? value.value : value;
        if (call.kind !== "call") this.fail(statement.line, "this expression has no effect", "SL-T002");
        this.expr(value);
        return;
      }
    }
  }

  private assign(statement: Extract<Stmt, { kind: "assign" }>): void {
    const variable = this.lookup(statement.name);
    if (variable === undefined) this.fail(statement.line, `${statement.name} is not declared`, "SL-T010");
    if (variable.constant) this.fail(statement.line, `${statement.name} is a constant`, "SL-T004");
    const value = this.expr(statement.value);
    const target = variable.type;
    if (statement.op !== "=") {
      const numeric = isNumber(target) && isNumber(value) && !target.nullable && !value.nullable && (target.base === "float" || value.base === "int");
      const text = statement.op === "+=" && target.base === "string" && value.base === "string" && !value.nullable;
      if (statement.op === "+=" && target.base === "string" && !text) {
        this.fail(statement.line, `${statement.name} += needs a string; write ${statement.name} += String(…)`, "SL-T009");
      }
      if (!numeric && !text) this.fail(statement.line, `${statement.op} needs ${DESCRIBE[target.base]} on both sides`, "SL-T004");
      return;
    }
    if (target.base === "list" && value.base === "list" && target.element !== value.element) {
      this.fail(statement.line, `${statement.name} is an array of ${target.element === "string" ? "strings" : "mixed values"}; it cannot hold an array of ${value.element === "string" ? "strings" : "mixed values"}`, "SL-T004");
    }
    const same = value.base === target.base || (target.base === "float" && value.base === "int") || target.base === "json" || (value.base === "null" && target.nullable);
    if (!same || (value.nullable && !target.nullable)) {
      this.fail(statement.line, `${statement.name} is ${DESCRIBE[target.base]}; it cannot hold ${value.nullable && same ? "a value that may be undefined" : DESCRIBE[value.base]}`, "SL-T004");
    }
  }

  // ---- expressions

  expr(expr: Expr): Type {
    const type = this.infer(expr);
    this.types.set(expr, type);
    return type;
  }

  /** Absent values print as "undefined" in JavaScript and "null" elsewhere, so they must be resolved first. */
  private notAbsent(expr: Expr, type: Type): void {
    if (type.nullable && type.base !== "json" && type.base !== "null") this.fail(expr.line, `${describeExpr(expr)} may be undefined, which prints differently in each language; use ?? first`, "SL-T009");
  }

  private stringified(expr: Expr): Type {
    const type = this.expr(expr);
    this.notAbsent(expr, type);
    return type;
  }

  private numeric(expr: Expr, what: string): Type {
    const type = this.expr(expr);
    if (!isNumber(type)) this.fail(expr.line, `${what} needs numbers; this is ${DESCRIBE[type.base]}`, "SL-T007");
    if (type.nullable) this.fail(expr.line, `${describeExpr(expr)} may be undefined; use ?? first`, "SL-T007");
    return type;
  }

  private infer(expr: Expr): Type {
    switch (expr.kind) {
      case "number":
        return t(expr.integer ? "int" : "float");
      case "string":
        return t("string");
      case "template":
        expr.parts.forEach((part) => {
          if (typeof part !== "string") this.stringified(part);
        });
        return t("string");
      case "boolean":
        return t("boolean");
      case "null":
        return t("null", true);
      case "name": {
        const variable = this.lookup(expr.name);
        if (variable === undefined) this.fail(expr.line, `${expr.name} is not available`, "SL-T010");
        if (variable.type.base === "input") this.fail(expr.line, `${expr.name} is not a value; read one input as ${expr.name}.<name>`, "SL-L001");
        return variable.type;
      }
      case "member":
        return this.member(expr);
      case "call":
        return this.call(expr, false);
      case "await": {
        if (expr.value.kind !== "call") this.fail(expr.line, "await is only used on next(…), ctx.send(…), ctx.clock.sleep(…), text() and json()", "SL-T012");
        return this.call(expr.value, true);
      }
      case "unary":
        if (expr.op === "!") {
          this.condition(expr.value);
          return t("boolean");
        }
        return t(this.numeric(expr.value, "unary -").base);
      case "binary":
        return this.binary(expr);
      case "logical":
        return this.logical(expr);
      case "conditional": {
        this.condition(expr.test);
        return join(this.expr(expr.then), this.expr(expr.otherwise));
      }
      case "object":
        expr.entries.forEach((entry) => this.expr(entry.value));
        return t("map");
      case "array": {
        const items = expr.items.map((item) => this.expr(item));
        const strings = items.length > 0 && items.every((item) => item.base === "string" && !item.nullable);
        return strings ? { base: "list", nullable: false, element: "string" } : t("list");
      }
      case "compare":
        return this.fail(expr.line, "a function is only allowed as the argument of toSorted: toSorted((a, b) => a - b)", "SL-T016");
    }
  }

  private binary(expr: Extract<Expr, { kind: "binary" }>): Type {
    const { op } = expr;
    if (op === "===" || op === "!==") {
      const left = this.expr(expr.left);
      const right = this.expr(expr.right);
      const comparable = (a: Type, b: Type): boolean =>
        a.base === b.base || (isNumber(a) && isNumber(b)) || a.base === "null" || b.base === "null" || a.base === "json" || b.base === "json";
      if (!comparable(left, right)) this.fail(expr.line, `compares ${DESCRIBE[left.base].replace(/^an? /, "a ")} with ${DESCRIBE[right.base]}; the result is always the same`, "SL-T006");
      return t("boolean");
    }
    if (op === "+") {
      const left = this.expr(expr.left);
      const right = this.expr(expr.right);
      if (left.base === "string" || right.base === "string") {
        this.notAbsent(expr.left, left);
        this.notAbsent(expr.right, right);
        return t("string");
      }
      this.numeric(expr.left, "+");
      this.numeric(expr.right, "+");
      return t(left.base === "int" && right.base === "int" ? "int" : "float");
    }
    const left = this.numeric(expr.left, op);
    const right = this.numeric(expr.right, op);
    if (op === "<" || op === "<=" || op === ">" || op === ">=") return t("boolean");
    if (op === "/" || op === "**") return t("float");
    return t(left.base === "int" && right.base === "int" ? "int" : "float");
  }

  private logical(expr: Extract<Expr, { kind: "logical" }>): Type {
    if (expr.op === "??") {
      const pure = expr.left.kind === "call" && ["req.header", "res.header", "ctx.state.get"].includes(this.peekBuiltin(expr.left));
      if (expr.left.kind !== "name" && expr.left.kind !== "member" && !pure) {
        this.fail(expr.line, "the left side of ?? must be a variable, a property read or a header or state read", "SL-T008");
      }
      const left = this.expr(expr.left);
      const right = this.expr(expr.right);
      return join({ ...left, nullable: false }, right);
    }
    this.condition(expr.left);
    this.condition(expr.right);
    return t("boolean");
  }

  private member(expr: Extract<Expr, { kind: "member" }>): Type {
    const path = memberPath(expr);
    if (this.fn.logic && path?.[0] === this.fn.params[0] && this.lookup(this.fn.params[0])?.type.base === "input") {
      const field = path.length === 2 ? this.config.find((candidate) => candidate.name === path[1]) : undefined;
      if (field === undefined) {
        const known = this.config.map((candidate) => candidate.name).join(", ") || "(none)";
        this.fail(expr.line, `${path.join(".")} is not an input; this logic function's input is: ${known}`, "SL-L001");
      }
      this.builtins.set(expr, "input");
      this.configFields.set(expr, field);
      return configType(field.type, field.optional, field.nullable);
    }
    const [ctxName] = [this.fn.params[2]];
    // ctx.config.<field>.<more> reads a member of the field, which is a string or JSON like any other.
    if (path?.[0] === ctxName && !(path[1] === "config" && path.length > 3) && this.lookup(ctxName)?.type.base === "ctx") {
      const rest = path.slice(1).join(".");
      if (path[1] === "config" && path.length === 3) {
        const field = this.config.find((candidate) => candidate.name === path[2]);
        if (field === undefined) {
          const known = this.config.map((candidate) => candidate.name).join(", ") || "(none)";
          this.fail(expr.line, `ctx.config has no field ${path[2] ?? ""}; this middleware's config is: ${known}`, "SL-T011");
        }
        this.builtins.set(expr, "ctx.config");
        this.configFields.set(expr, field);
        return configType(field.type, field.optional, field.nullable);
      }
      const reads: Readonly<Record<string, Builtin>> = {
        "operation.name": "ctx.operation.name",
        "operation.method": "ctx.operation.method",
        "operation.path": "ctx.operation.path",
        "sdk.name": "ctx.sdk.name",
        "sdk.version": "ctx.sdk.version",
        "sdk.language": "ctx.sdk.language",
      };
      const builtin = reads[rest];
      if (builtin !== undefined) {
        this.builtins.set(expr, builtin);
        return t("string");
      }
      this.fail(expr.line, `ctx has no member ${rest}`, "SL-T011");
    }
    if (path?.[0] === "Math") this.fail(expr.line, `Math.${path[1] ?? ""} must be called`, "SL-T010");
    const object = this.expr(expr.object);
    switch (object.base) {
      case "request":
        if (expr.name === "method" || expr.name === "url") {
          this.builtins.set(expr, expr.name === "method" ? "req.method" : "req.url");
          return t("string");
        }
        return this.fail(expr.line, `a request has no member ${expr.name}`, "SL-T011");
      case "response":
        if (expr.name === "status") {
          this.builtins.set(expr, "res.status");
          return t("int");
        }
        return this.fail(expr.line, `a response has no member ${expr.name}`, "SL-T011");
      case "string":
      case "list":
        if (expr.name === "length" && !object.nullable) {
          this.builtins.set(expr, object.base === "string" ? "string.length" : "list.length");
          return t("int");
        }
        if (object.nullable) return this.fail(expr.line, `${describeExpr(expr.object)} may be undefined; use ?? first`, "SL-T014");
        return this.fail(expr.line, `${DESCRIBE[object.base]} has no member ${expr.name}; use length${object.base === "string" ? "" : " or a method"}`, "SL-T011");
      case "json":
      case "map":
        // A JSON value is a string, a number, an array or an object only at run time, so its length is not the same everywhere.
        if (expr.name === "length") this.fail(expr.line, `${describeExpr(expr.object)}.length is not available on a JSON value; write String(${describeExpr(expr.object)}).length for text, or count the items of an array with for … of`, "SL-T014");
        this.builtins.set(expr, "json.get");
        return t("json", true);
      case "error":
        if (expr.name === "message") {
          this.builtins.set(expr, "error.message");
          return t("string");
        }
        return this.fail(expr.line, `an error has no member ${expr.name}; use error.message`, "SL-T011");
      default:
        return this.fail(expr.line, `${DESCRIBE[object.base]} has no member ${expr.name}`, "SL-T011");
    }
  }

  private peekBuiltin(expr: Extract<Expr, { kind: "call" }>): Builtin {
    const callee = expr.callee;
    const project = callee.kind === "name" && this.lookup(callee.name) === undefined && (this.functions.some((candidate) => candidate.name === callee.name) || this.later.includes(callee.name));
    if (project) return "logic";
    return this.resolveCall(expr).id;
  }

  /** Checks a call returned without await as if it were awaited. */
  private callType(expr: Extract<Expr, { kind: "call" }>): Type {
    const type = this.call(expr, true);
    this.types.set(expr, type);
    return type;
  }

  /** A call of one of the project's logic functions: `feeCents({ amountCents: 100, country })`, every input once. */
  private logicCall(expr: Extract<Expr, { kind: "call" }>, logic: LogicFunction, awaited: boolean): Type {
    if (awaited) this.fail(expr.line, "await is only used on next(…), ctx.send(…), ctx.clock.sleep(…), text() and json()", "SL-T012");
    const arg = expr.args[0];
    if (expr.args.length !== 1 || arg?.kind !== "object") this.fail(expr.line, `${logic.name} takes one object with its inputs: ${logic.name}({ ${logic.input.map((field) => field.name).join(", ")} })`, "SL-L006");
    const given = new Map(arg.entries.map((entry) => [entry.key, entry.value]));
    if (given.size !== arg.entries.length) this.fail(arg.line, `an input of ${logic.name} is given twice`, "SL-L006");
    for (const key of given.keys()) {
      if (!logic.input.some((field) => field.name === key)) this.fail(arg.line, `${logic.name} has no input ${key}; its inputs are ${logic.input.map((field) => field.name).join(", ")}`, "SL-L006");
    }
    // Arguments are evaluated in the order written in TypeScript and in declared order elsewhere: they must agree.
    const written = arg.entries.map((entry) => entry.key).join(", ");
    const declared = logic.input.map((field) => field.name).join(", ");
    if (given.size === logic.input.length && written !== declared) this.fail(arg.line, `write the inputs of ${logic.name} in declared order: ${declared}`, "SL-L006");
    for (const field of logic.input) {
      const value = given.get(field.name);
      if (value === undefined) this.fail(arg.line, `${logic.name} needs its input ${field.name}`, "SL-L006");
      const expected = inputType(field);
      const actual = this.expr(value);
      const fits = !actual.nullable && (actual.base === expected.base || (actual.base === "int" && expected.base === "float"));
      if (!fits) this.fail(value.line, `input ${field.name} of ${logic.name} is ${DESCRIBE[expected.base]}; this is ${actual.nullable ? "possibly undefined" : DESCRIBE[actual.base]}`, "SL-L006");
    }
    this.builtins.set(expr, "logic");
    this.logicCalls.set(expr, logic);
    return inputType({ name: logic.name, type: logic.returns, optional: false, nullable: false });
  }

  private call(expr: Extract<Expr, { kind: "call" }>, awaited: boolean): Type {
    const callee = expr.callee;
    const logic = callee.kind === "name" && this.lookup(callee.name) === undefined ? this.functions.find((candidate) => candidate.name === callee.name) : undefined;
    if (logic !== undefined) return this.logicCall(expr, logic, awaited);
    if (callee.kind === "name" && this.lookup(callee.name) === undefined && this.later.includes(callee.name)) {
      this.fail(expr.line, `a logic function calls only those listed before it in logic, so nothing recurses; list ${callee.name} before ${this.fn.name}`, "SL-L007");
    }
    const builtin = this.resolveCall(expr);
    this.builtins.set(expr, builtin.id);
    const label = builtin.label;
    if (ASYNC.has(builtin.id) && !awaited) this.fail(expr.line, `${label}(…) must be awaited`, "SL-T012");
    if (!ASYNC.has(builtin.id) && awaited) this.fail(expr.line, "await is only used on next(…), ctx.send(…), ctx.clock.sleep(…), text() and json()", "SL-T012");
    if (builtin.arity !== undefined && !builtin.arity.includes(expr.args.length)) this.fail(expr.line, `${label} takes ${builtin.arity.join(" or ")} argument(s)`, "SL-T011");
    // The comparison of toSorted is not a value; it is read as a direction.
    const comparison = builtin.id === "list.toSorted" && expr.args[0]?.kind === "compare";
    const args = expr.args.map((arg) => (comparison && arg.kind === "compare" ? t("void") : this.expr(arg)));
    builtin.literals?.forEach((index) => {
      const arg = expr.args[index];
      if (arg !== undefined && (arg.kind !== "string" || (index === 0 && arg.value === ""))) {
        this.fail(arg.line, `${label} takes literal text${index === 0 ? " that is not empty" : ""} here: the languages differ on empty or computed patterns`, "SL-T015");
      }
    });
    const dollar = builtin.noDollar === undefined ? undefined : expr.args[builtin.noDollar];
    if (dollar?.kind === "string" && dollar.value.includes("$")) this.fail(dollar.line, `${label} does not take $ in its replacement: JavaScript reads $& and $1 in it`, "SL-T015");
    builtin.args?.forEach((expected, index) => {
      const actual = args[index];
      const arg = expr.args[index];
      if (actual === undefined || arg === undefined || expected === "any") return;
      if (expected === "number") {
        this.numeric(arg, label);
        return;
      }
      if (expected === "int") {
        if (actual.base !== "int" || actual.nullable) this.fail(arg.line, `${label} needs whole numbers; this is ${actual.nullable ? "possibly undefined" : actual.base === "float" ? "a number that may have a fraction (Math.floor makes an integer)" : DESCRIBE[actual.base]}`, "SL-T014");
        return;
      }
      if (expected === "string" && (builtin.id.startsWith("string.") || builtin.id.startsWith("list.")) && (actual.base !== "string" || actual.nullable)) {
        this.fail(arg.line, `${label} needs a string here; this is ${actual.nullable ? "possibly undefined" : DESCRIBE[actual.base]}`, "SL-T014");
      }
      if (actual.base !== expected && actual.base !== "json") this.fail(arg.line, `${label} needs ${DESCRIBE[expected]} here; this is ${DESCRIBE[actual.base]}`, "SL-T011");
    });
    if ((builtin.id === "ctx.state.set" || builtin.id === "ctx.state.setIfAbsent") && expr.args[2] !== undefined) {
      const options = expr.args[2];
      if (options.kind !== "object" || options.entries.length !== 1 || options.entries[0]?.key !== "ttlMs") this.fail(options.line, `the third argument of ${label} is { ttlMs }`, "SL-T013");
      this.numeric(options.entries[0].value, "ttlMs");
    }
    if (builtin.id === "Math.min" || builtin.id === "Math.max") {
      if (expr.args.length < 2) this.fail(expr.line, `${label} takes at least two numbers`, "SL-T011");
      const types = expr.args.map((arg) => this.numeric(arg, label));
      return t(types.every((type) => type.base === "int") ? "int" : "float");
    }
    if (builtin.id === "Math.abs") return t(this.numeric(expr.args[0] ?? expr, label).base);
    if (builtin.id === "String" && expr.args[0] !== undefined) this.notAbsent(expr.args[0], args[0] ?? t("json"));
    return builtin.returns;
  }

  /** A logic function is pure, so it never draws randomness (SL-L003); middleware may. */
  private impure<T extends { readonly id: Builtin; readonly label: string }>(expr: Extract<Expr, { kind: "call" }>, call: T): T {
    if (this.fn.logic && (call.id === "Math.random" || call.id === "randomUUID")) {
      this.fail(expr.line, `${call.label} is not available in a logic function, which is pure: the same inputs must give the same result. Draw randomness in a middleware and pass it in as an input`, "SL-L003");
    }
    return call;
  }

  private resolveCall(expr: Extract<Expr, { kind: "call" }>): Resolved {
    const callee = expr.callee;
    const [, next, ctx] = this.fn.params;
    if (callee.kind === "name") {
      if (callee.name === next) return { id: "next", label: "next", returns: t("response"), arity: [1], args: ["request"] };
      if (callee.name === "String") return { id: "String", label: "String", returns: t("string"), arity: [1], args: ["any"] };
      if (callee.name === "Number") return { id: "Number", label: "Number", returns: t("float"), arity: [1], args: ["string"] };
      if (callee.name === "btoa") return { id: "btoa", label: "btoa", returns: t("string"), arity: [1], args: ["string"] };
      if (callee.name === "encodeURIComponent") return { id: "encodeURIComponent", label: "encodeURIComponent", returns: t("string"), arity: [1], args: ["string"] };
      // Helpers from @sdkloom/core: a random UUID (version 4) and HMAC-SHA256 of UTF-8 text with a UTF-8 key.
      if (callee.name === "randomUUID") return this.impure(expr, { id: "randomUUID", label: "randomUUID", returns: t("string"), arity: [0], args: [] });
      if (callee.name === "hmacSha256Hex" || callee.name === "hmacSha256Base64") return { id: callee.name, label: callee.name, returns: t("string"), arity: [2], args: ["string", "string"] };
      if (this.lookup(callee.name) === undefined) this.fail(expr.line, `${callee.name} is not available`, "SL-T010");
      return this.fail(expr.line, `${callee.name} cannot be called`, "SL-T011");
    }
    if (callee.kind !== "member") return this.fail(expr.line, "this cannot be called", "SL-T011");
    const path = memberPath(callee);
    // JSON text (a header, a state value, a request body) as a JSON value, read like the result of json().
    if (path?.[0] === "JSON") {
      if (path[1] !== "parse" || path.length !== 2) this.fail(expr.line, `JSON.${path.slice(1).join(".")} is not available; use JSON.parse`, "SL-T010");
      return { id: "JSON.parse", label: "JSON.parse", returns: t("json", true), arity: [1], args: ["any"] };
    }
    if (path?.[0] === "Math") {
      const math: Readonly<Record<string, { id: Builtin; returns: Type; arity?: readonly number[]; args?: readonly ("number" | "any")[] }>> = {
        min: { id: "Math.min", returns: t("float") },
        max: { id: "Math.max", returns: t("float") },
        floor: { id: "Math.floor", returns: t("int"), arity: [1], args: ["number"] },
        ceil: { id: "Math.ceil", returns: t("int"), arity: [1], args: ["number"] },
        abs: { id: "Math.abs", returns: t("float"), arity: [1], args: ["number"] },
        random: { id: "Math.random", returns: t("float"), arity: [0] },
      };
      const found = math[path[1] ?? ""];
      if (found === undefined || path.length !== 2) this.fail(expr.line, `Math.${path.slice(1).join(".")} is not available; use Math.min, max, floor, ceil, abs or random`, "SL-T010");
      return this.impure(expr, { ...found, label: `Math.${path[1] ?? ""}` });
    }
    if (path?.[0] === ctx && path[1] !== "config" && this.lookup(ctx)?.type.base === "ctx") {
      const rest = path.slice(1).join(".");
      const label = `ctx.${rest}`;
      const ctxCalls: Readonly<Record<string, { id: Builtin; returns: Type; arity: readonly number[]; args: readonly (Base | "number" | "any")[] }>> = {
        "clock.now": { id: "ctx.clock.now", returns: t("int"), arity: [0], args: [] },
        "clock.sleep": { id: "ctx.clock.sleep", returns: t("void"), arity: [1], args: ["number"] },
        "state.get": { id: "ctx.state.get", returns: t("json", true), arity: [1], args: ["string"] },
        "state.set": { id: "ctx.state.set", returns: t("void"), arity: [2, 3], args: ["string", "any"] },
        "state.setIfAbsent": { id: "ctx.state.setIfAbsent", returns: t("boolean"), arity: [2, 3], args: ["string", "any"] },
        "state.delete": { id: "ctx.state.delete", returns: t("void"), arity: [1], args: ["string"] },
        "state.deleteIf": { id: "ctx.state.deleteIf", returns: t("void"), arity: [2], args: ["string", "string"] },
        emit: { id: "ctx.emit", returns: t("void"), arity: [2], args: ["string", "map"] },
        request: { id: "ctx.request", returns: t("request"), arity: [2], args: ["string", "string"] },
        send: { id: "ctx.send", returns: t("response"), arity: [1], args: ["request"] },
      };
      const found = ctxCalls[rest];
      if (found === undefined) this.fail(expr.line, `ctx has no method ${rest}`, "SL-T011");
      return { ...found, label };
    }
    if (path?.[0] === "Date" || path?.[0] === "JSON" || path?.[0] === "console" || path?.[0] === "Object" || path?.[0] === "Promise") {
      this.fail(expr.line, `${path[0]} is not available`, "SL-T010");
    }
    const object = this.expr(callee.object);
    const name = callee.name;
    if (object.base === "request") {
      const calls: Readonly<Record<string, { id: Builtin; returns: Type; arity: readonly number[]; args: readonly Base[] }>> = {
        header: { id: "req.header", returns: t("string", true), arity: [1], args: ["string"] },
        withHeader: { id: "req.withHeader", returns: t("request"), arity: [2], args: ["string", "string"] },
        withoutHeader: { id: "req.withoutHeader", returns: t("request"), arity: [1], args: ["string"] },
        withUrl: { id: "req.withUrl", returns: t("request"), arity: [1], args: ["string"] },
        withBody: { id: "req.withBody", returns: t("request"), arity: [1], args: ["string"] },
        text: { id: "req.text", returns: t("string"), arity: [0], args: [] },
      };
      const found = calls[name];
      if (found === undefined) this.fail(expr.line, `a request has no member ${name}`, "SL-T011");
      return { ...found, label: `request.${name}` };
    }
    if (object.base === "response") {
      const calls: Readonly<Record<string, { id: Builtin; returns: Type; arity: readonly number[]; args: readonly Base[] }>> = {
        header: { id: "res.header", returns: t("string", true), arity: [1], args: ["string"] },
        text: { id: "res.text", returns: t("string"), arity: [0], args: [] },
        json: { id: "res.json", returns: t("json", true), arity: [0], args: [] },
      };
      const found = calls[name];
      if (found === undefined) this.fail(expr.line, `a response has no member ${name}`, "SL-T011");
      return { ...found, label: `response.${name}` };
    }
    if (object.base === "string" || object.base === "list") {
      const methods = object.base === "string" ? STRING_METHODS : LIST_METHODS;
      const found = Object.hasOwn(methods, name) ? methods[name] : undefined;
      const kind = object.base === "string" ? "a string" : "an array";
      if (found === undefined) this.fail(expr.line, `${kind} has no method ${name}; the methods are ${object.base === "string" ? STRING_METHOD_NAMES : LIST_METHOD_NAMES}`, "SL-T014");
      if (object.nullable) this.fail(expr.line, `${describeExpr(callee.object)} may be undefined; use ?? first`, "SL-T014");
      const problem = object.base === "list" ? listProblem(found.id, object, expr.args.length) : undefined;
      if (problem !== undefined) this.fail(expr.line, problem, "SL-T016");
      return { ...found, returns: found.returns(object), label: `${object.base === "string" ? "string" : "array"}.${name}` };
    }
    if ((object.base === "json" || object.base === "map") && (Object.hasOwn(STRING_METHODS, name) || Object.hasOwn(LIST_METHODS, name))) {
      return this.fail(expr.line, `${describeExpr(callee.object)} is a JSON value, whose type is only known at run time, so ${name} is not available; for text write String(${describeExpr(callee.object)}).${name}(…)`, "SL-T014");
    }
    return this.fail(expr.line, `${DESCRIBE[object.base]} has no method ${name}`, "SL-T011");
  }
}

interface Resolved {
  readonly id: Builtin;
  readonly label: string;
  readonly returns: Type;
  readonly arity?: readonly number[];
  readonly args?: readonly (Base | "number" | "int" | "any")[];
  readonly literals?: readonly number[];
  readonly noDollar?: number;
}

function join(a: Type, b: Type): Type {
  if (a.base === "null") return { ...b, nullable: true };
  if (b.base === "null") return { ...a, nullable: true };
  const nullable = a.nullable || b.nullable;
  if (a.base === b.base) return a.element !== undefined && a.element === b.element ? { base: a.base, nullable, element: a.element } : { base: a.base, nullable };
  if (isNumber(a) && isNumber(b)) return { base: "float", nullable };
  return { base: "json", nullable };
}

/** ctx.clock.now → ["ctx", "clock", "now"]; undefined when the chain does not start with a name. */
export function memberPath(expr: Expr): string[] | undefined {
  if (expr.kind === "name") return [expr.name];
  if (expr.kind !== "member") return undefined;
  const object = memberPath(expr.object);
  return object === undefined ? undefined : [...object, expr.name];
}

function describeExpr(expr: Expr): string {
  return memberPath(expr)?.join(".") ?? "this value";
}

/** functions: the project's logic functions, which the middleware may call. */
export function checkMiddleware(fn: MiddlewareFunction, config: readonly Field[], functions: readonly LogicFunction[] = []): Checked {
  return new Checker(fn, config, functions).run();
}

/** Checks a logic function: its input fields are read as input.<name>, and every return gives the declared type. */
export function checkLogic(fn: MiddlewareFunction, input: readonly Field[], returns: TypeNode, functions: readonly LogicFunction[] = []): Checked {
  // Only functions listed before this one can be called: the call graph has no cycles.
  const index = functions.findIndex((candidate) => candidate.name === fn.name);
  const callable = index < 0 ? functions : functions.slice(0, index);
  const later = index < 0 ? [] : functions.slice(index).map((candidate) => candidate.name);
  return new Checker(fn, input, callable, configType(returns, false, false), later).run();
}
