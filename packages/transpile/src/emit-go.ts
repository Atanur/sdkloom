// Checked subset AST → a Go function. Integers are int64, other numbers float64; values that may be absent and JSON
// values are `any`. Go has no exceptions: fallible calls go through sdkruntime.Must, which panics with the error, and
// one recover per middleware (and per try) turns the panic back into an error, so `throw` and try/catch keep their
// JavaScript meaning.

import type { Expr, Stmt } from "./ast.ts";
import { inputType, logicArgs, STRING_PARAMS, type Builtin, type Checked, type Type } from "./check.ts";
import { TranspileError } from "./errors.ts";

const KEYWORDS = new Set([
  "break", "case", "chan", "const", "continue", "default", "defer", "else", "fallthrough", "for", "func", "go", "goto", "if", "import",
  "interface", "map", "package", "range", "return", "select", "struct", "switch", "type", "var",
  // predeclared names the emitted code relies on, and the packages it imports
  "any", "append", "bool", "error", "false", "float64", "int64", "len", "make", "new", "nil", "panic", "recover", "string", "true",
  "math", "rand", "sdkruntime", "result", "err", "done", "value", "recovered",
]);

export function goName(name: string): string {
  return KEYWORDS.has(name) ? `${name}_` : name;
}

/** The Go type of a checked type: anything that may be absent, and JSON, is `any`. */
export function goType(type: Type): string {
  if (type.nullable) return "any";
  switch (type.base) {
    case "int":
      return "int64";
    case "float":
      return "float64";
    case "boolean":
      return "bool";
    case "string":
      return "string";
    case "request":
      return "sdkruntime.Request";
    case "response":
      return "sdkruntime.Response";
    case "map":
      return "map[string]any";
    case "list":
      return "[]any";
    case "error":
      return "error";
    default:
      return "any";
  }
}

/** sdkruntime helper that turns an `any` into the concrete type, failing like a JavaScript TypeError. */
const FROM_ANY: Readonly<Partial<Record<Type["base"], string>>> = {
  int: "sdkruntime.ToInt64",
  float: "sdkruntime.ToFloat64",
  string: "sdkruntime.ToStr",
  boolean: "sdkruntime.ToBool",
  map: "sdkruntime.ToMap",
  list: "sdkruntime.ToList",
  request: "sdkruntime.ToRequest",
  response: "sdkruntime.ToResponse",
};

const ZERO_RESPONSE = "sdkruntime.Response{}";

class GoEmitter {
  private readonly lines: string[] = [];
  private readonly checked: Checked;
  private readonly param: (index: 0 | 1 | 2) => string;
  /** How deep in try closures the current statement is; a return there leaves the closure, not the function. */
  private tries = 0;
  /** How deep in loops; a break inside a try closure cannot reach its loop. */
  private loopsOutsideTry = 0;

  private readonly logicName: (name: string) => string;

  constructor(checked: Checked, logicName: (name: string) => string) {
    this.checked = checked;
    this.logicName = logicName;
    this.param = (index) => goName(checked.fn.params[index]);
  }

  private type(expr: Expr): Type {
    const type = this.checked.types.get(expr);
    if (type === undefined) throw new Error(`internal: no type for ${expr.kind} at line ${expr.line}`);
    return type;
  }

  private line(depth: number, text: string): void {
    this.lines.push(`${"\t".repeat(depth)}${text}`);
  }

  run(): string {
    const fn = this.checked.fn;
    const logic = this.checked.logic;
    if (logic === undefined) {
      this.line(0, `func ${goName(fn.name)}(${this.param(0)} sdkruntime.Request, ${this.param(1)} sdkruntime.Next, ${this.param(2)} sdkruntime.Context) (result sdkruntime.Response, err error) {`);
      this.line(1, "defer sdkruntime.Recover(&err)");
      this.line(1, `_, _, _ = ${this.param(0)}, ${this.param(1)}, ${this.param(2)}`);
    } else {
      const params = logic.input.map((field) => `${goName(field.name)} ${goType(inputType(field))}`).join(", ");
      this.line(0, `func ${goName(fn.name)}(${params}) (result ${goType(logic.returns)}, err error) {`);
      this.line(1, "defer sdkruntime.Recover(&err)");
    }
    this.block(fn.body, 1);
    const last = fn.body.at(-1);
    if (last?.kind !== "return" && last?.kind !== "throw") this.line(1, 'panic("sdkloom: the middleware ended without a return")');
    this.line(0, "}");
    return `${this.lines.join("\n")}\n`;
  }

  private block(statements: readonly Stmt[], depth: number): void {
    statements.forEach((statement) => this.statement(statement, depth));
  }

  private declareVariable(statement: Extract<Stmt, { kind: "let" }>, depth: number): void {
    const type = this.checked.declarations.get(statement);
    if (type === undefined) throw new Error("internal: undeclared variable");
    const name = goName(statement.name);
    this.line(depth, `var ${name} ${goType(type)} = ${this.coerce(statement.init, type)}`);
    // JavaScript allows a variable nobody reads; Go does not.
    this.line(depth, `_ = ${name}`);
  }

  /** A statement as it appears in a for header (Go only allows simple statements there). */
  private simple(statement: Stmt): string {
    if (statement.kind === "assign") {
      const target = this.variableType(statement.name, statement.line);
      const op = statement.op;
      if (op === "=") return `${goName(statement.name)} = ${this.coerce(statement.value, target)}`;
      if (target.base === "string") return `${goName(statement.name)} += ${this.text(statement.value)}`;
      return `${goName(statement.name)} ${op} ${this.coerce(statement.value, target)}`;
    }
    if (statement.kind === "expression") return this.expr(statement.value);
    throw new Error(`internal: ${statement.kind} in a for header`);
  }

  private variableType(name: string, line: number): Type {
    for (const [statement, type] of this.checked.declarations) {
      if ((statement.kind === "let" || statement.kind === "forOf") && statement.name === name) return type;
    }
    throw new Error(`internal: unknown variable ${name} at line ${line}`);
  }

  private returnValue(value: string): string {
    return this.tries > 0 ? `return true, ${value}` : `return ${value}, nil`;
  }

  private statement(statement: Stmt, depth: number): void {
    switch (statement.kind) {
      case "let":
        return this.declareVariable(statement, depth);
      case "assign":
      case "expression":
        return this.line(depth, statement.kind === "expression" && this.isValue(statement.value) ? `_ = ${this.simple(statement)}` : this.simple(statement));
      case "if":
        return this.ifStatement(statement, depth);
      case "for": {
        this.line(depth, "{");
        if (statement.init?.kind === "let") this.declareVariable(statement.init, depth + 1);
        else if (statement.init !== undefined) this.line(depth + 1, this.simple(statement.init));
        const update = statement.update === undefined ? "" : this.simple(statement.update);
        this.line(depth + 1, `for ; ${this.expr(statement.test)}; ${update} {`);
        this.loop(statement.body, depth + 2);
        this.line(depth + 1, "}");
        return this.line(depth, "}");
      }
      case "forOf": {
        const name = goName(statement.name);
        if (this.checked.declarations.get(statement)?.base === "string") {
          this.line(depth, `for _, ${name}__raw := range sdkruntime.Iterate(${this.expr(statement.iterable)}) {`);
          this.line(depth + 1, `${name} := sdkruntime.ToStr(${name}__raw)`);
        } else {
          this.line(depth, `for _, ${name} := range sdkruntime.Iterate(${this.expr(statement.iterable)}) {`);
        }
        this.line(depth + 1, `_ = ${name}`);
        this.loop(statement.body, depth + 1);
        return this.line(depth, "}");
      }
      case "while":
        this.line(depth, `for ${this.expr(statement.test)} {`);
        this.loop(statement.body, depth + 1);
        return this.line(depth, "}");
      case "break":
        if (this.loopsOutsideTry === 0) throw new TranspileError(this.checked.fn.name, statement.line, "Go cannot break out of a loop from inside try; move the loop into the try", "SL-T002");
        return this.line(depth, "break");
      case "return":
        return this.line(depth, this.returnValue(this.coerce(statement.value, this.checked.logic?.returns ?? { base: "response", nullable: false })));
      case "throw":
        return this.line(depth, `panic(sdkruntime.Throw(${this.text(statement.message)}))`);
      case "try":
        return this.tryStatement(statement, depth);
    }
  }

  private loop(body: readonly Stmt[], depth: number): void {
    this.loopsOutsideTry += 1;
    this.block(body, depth);
    this.loopsOutsideTry -= 1;
  }

  /** Calls whose result Go would refuse to drop silently are assigned to _. */
  private isValue(expr: Expr): boolean {
    const inner = expr.kind === "await" ? expr.value : expr;
    if (inner.kind !== "call") return true;
    const builtin = this.checked.builtins.get(inner);
    return !["ctx.clock.sleep", "ctx.state.set", "ctx.state.delete", "ctx.state.deleteIf", "ctx.emit"].includes(builtin ?? "");
  }

  private ifStatement(statement: Extract<Stmt, { kind: "if" }>, depth: number): void {
    this.line(depth, `if ${this.expr(statement.test)} {`);
    this.block(statement.then, depth + 1);
    let otherwise = statement.otherwise;
    while (otherwise !== undefined && otherwise.length === 1 && otherwise[0]?.kind === "if") {
      const nested: Extract<Stmt, { kind: "if" }> = otherwise[0];
      this.line(depth, `} else if ${this.expr(nested.test)} {`);
      this.block(nested.then, depth + 1);
      otherwise = nested.otherwise;
    }
    if (otherwise !== undefined) {
      this.line(depth, "} else {");
      this.block(otherwise, depth + 1);
    }
    this.line(depth, "}");
  }

  /** The zero value of the function's result, for paths of a try closure that do not return. */
  private zeroResult(): string {
    const base = this.checked.logic?.returns.base;
    if (base === undefined) return ZERO_RESPONSE;
    return base === "string" ? '""' : base === "boolean" ? "false" : "0";
  }

  /** try { … } catch (e) { … } as a closure whose recover runs the handler; returns inside either leave the function. */
  private tryStatement(statement: Extract<Stmt, { kind: "try" }>, depth: number): void {
    const saved = this.loopsOutsideTry;
    this.loopsOutsideTry = 0;
    const outer = this.tries;
    this.tries = outer + 1;
    const result = this.checked.logic === undefined ? "sdkruntime.Response" : goType(this.checked.logic.returns);
    const zero = this.zeroResult();
    this.line(depth, `if done, value := func() (done bool, value ${result}) {`);
    this.line(depth + 1, "defer func() {");
    this.line(depth + 2, "if recovered := recover(); recovered != nil {");
    this.line(depth + 3, `${goName(statement.param)} := sdkruntime.Caught(recovered)`);
    this.line(depth + 3, `_ = ${goName(statement.param)}`);
    this.line(depth + 3, `done, value = func() (bool, ${result}) {`);
    this.block(statement.handler, depth + 4);
    this.line(depth + 4, `return false, ${zero}`);
    this.line(depth + 3, "}()");
    this.line(depth + 2, "}");
    this.line(depth + 1, "}()");
    this.block(statement.body, depth + 1);
    this.line(depth + 1, `return false, ${zero}`);
    this.tries = outer;
    this.loopsOutsideTry = saved;
    this.line(depth, "}(); done {");
    this.line(depth + 1, this.returnValue("value"));
    this.line(depth, "}");
  }

  /** An expression for a slot of the given type. */
  private coerce(expr: Expr, target: Type): string {
    const actual = this.type(expr);
    const value = this.expr(expr);
    if (expr.kind === "null") return target.nullable || goType(target) === "any" ? "nil" : value;
    const from = goType(actual);
    const to = goType(target);
    if (from === to) return value;
    if (to === "any") return value;
    if (from === "any") return `${FROM_ANY[target.base] ?? "sdkruntime.ToAny"}(${value})`;
    if (from === "int64" && to === "float64") return `float64(${value})`;
    return value;
  }

  /** A number as float64, whatever its type. */
  private float(expr: Expr): string {
    return this.coerce(expr, { base: "float", nullable: false });
  }

  private text(expr: Expr): string {
    const type = this.type(expr);
    return type.base === "string" && !type.nullable ? this.expr(expr) : `sdkruntime.JsStr(${this.expr(expr)})`;
  }

  private args(expr: Extract<Expr, { kind: "call" }>, builtin: Builtin): string[] {
    const strings = STRING_PARAMS[builtin] ?? [];
    return expr.args.map((arg, index) => (arg.kind === "compare" ? "" : strings.includes(index) ? this.text(arg) : this.expr(arg)));
  }

  /** A typed immediately-called function: Go has no conditional expression. */
  private choose(test: string, type: Type, then: string, otherwise: string): string {
    return `func() ${goType(type)} {\n\t\tif ${test} {\n\t\t\treturn ${then}\n\t\t}\n\t\treturn ${otherwise}\n\t}()`;
  }

  expr(expr: Expr): string {
    switch (expr.kind) {
      case "number":
        if (expr.integer) return `int64(${expr.value})`;
        return /[.eE]/.test(String(expr.value)) ? `float64(${expr.value})` : `float64(${expr.value}.0)`;
      case "string":
        return JSON.stringify(expr.value).replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");
      case "template": {
        const parts = expr.parts.map((part) => (typeof part === "string" ? this.expr({ kind: "string", line: expr.line, value: part }) : this.text(part)));
        return parts.length === 0 ? '""' : `(${parts.join(" + ")})`;
      }
      case "boolean":
        return String(expr.value);
      case "null":
        return "nil";
      case "name":
        return goName(expr.name);
      case "member":
        return this.member(expr);
      case "call":
        return this.call(expr);
      case "await":
        return this.expr(expr.value);
      case "unary":
        return expr.op === "!" ? `(!${this.expr(expr.value)})` : `(-${this.expr(expr.value)})`;
      case "binary":
        return this.binary(expr);
      case "logical": {
        if (expr.op !== "??") return `(${this.expr(expr.left)} ${expr.op} ${this.expr(expr.right)})`;
        const type = this.type(expr);
        const left = this.expr(expr.left);
        return this.choose(`${left} != nil`, type, this.coerceText(left, this.type(expr.left), type), this.coerce(expr.right, type));
      }
      case "conditional": {
        const type = this.type(expr);
        return this.choose(this.expr(expr.test), type, this.coerce(expr.then, type), this.coerce(expr.otherwise, type));
      }
      case "object":
        return `map[string]any{${expr.entries.map((entry) => `${JSON.stringify(entry.key)}: ${this.expr(entry.value)}`).join(", ")}}`;
      case "array":
        return `[]any{${expr.items.map((item) => this.expr(item)).join(", ")}}`;
      case "compare":
        throw new Error(`internal: a comparison is only read by toSorted (line ${expr.line})`);
    }
  }

  /** Like coerce, for an already emitted expression (the left side of ??, read twice). */
  private coerceText(value: string, actual: Type, target: Type): string {
    const from = goType(actual);
    const to = goType(target);
    if (from === to || to === "any") return value;
    if (from === "any") return `${FROM_ANY[target.base] ?? "sdkruntime.ToAny"}(${value})`;
    if (from === "int64" && to === "float64") return `float64(${value})`;
    return value;
  }

  private numeric(type: Type): boolean {
    return !type.nullable && (type.base === "int" || type.base === "float");
  }

  private binary(expr: Extract<Expr, { kind: "binary" }>): string {
    const left = this.type(expr.left);
    const right = this.type(expr.right);
    const a = this.expr(expr.left);
    const b = this.expr(expr.right);
    const floats = left.base === "float" || right.base === "float";
    const number = (side: Expr): string => (floats ? this.float(side) : this.expr(side));
    switch (expr.op) {
      case "===":
      case "!==":
        return this.equality(expr, left, right, a, b);
      case "+":
        if (left.base === "string" || right.base === "string") return `(${this.text(expr.left)} + ${this.text(expr.right)})`;
        return `(${number(expr.left)} + ${number(expr.right)})`;
      case "/":
        return `sdkruntime.JsDiv(${this.float(expr.left)}, ${this.float(expr.right)})`;
      case "**":
        return `sdkruntime.JsPow(${this.float(expr.left)}, ${this.float(expr.right)})`;
      case "%":
        return floats ? `sdkruntime.JsModFloat(${this.float(expr.left)}, ${this.float(expr.right)})` : `(${a} % ${b})`;
      case "<":
      case "<=":
      case ">":
      case ">=":
        if (left.base === "string" && right.base === "string") return `(${a} ${expr.op} ${b})`;
        return `(${number(expr.left)} ${expr.op} ${number(expr.right)})`;
      default:
        return `(${number(expr.left)} ${expr.op} ${number(expr.right)})`;
    }
  }

  private equality(expr: Extract<Expr, { kind: "binary" }>, left: Type, right: Type, a: string, b: string): string {
    const equal = expr.op === "===";
    const other = expr.right.kind === "null" ? { type: left, code: a } : expr.left.kind === "null" ? { type: right, code: b } : undefined;
    if (other !== undefined) {
      // A value Go knows is present is never null.
      if (goType(other.type) !== "any") return equal ? "false" : "true";
      return `(${other.code} ${equal ? "==" : "!="} nil)`;
    }
    const plain = (type: Type): boolean => this.numeric(type) || (!type.nullable && (type.base === "boolean" || type.base === "string"));
    if (plain(left) && plain(right) && (left.base === right.base || (this.numeric(left) && this.numeric(right)))) {
      const floats = left.base === "float" || right.base === "float";
      const side = (code: Expr): string => (floats ? this.float(code) : this.expr(code));
      return `(${side(expr.left)} ${equal ? "==" : "!="} ${side(expr.right)})`;
    }
    return `(${equal ? "" : "!"}sdkruntime.JsSame(${a}, ${b}))`;
  }

  private member(expr: Extract<Expr, { kind: "member" }>): string {
    const builtin = this.checked.builtins.get(expr);
    const ctx = this.param(2);
    switch (builtin) {
      case "input":
        return goName(this.checked.configFields.get(expr)?.name ?? expr.name);
      case "ctx.config": {
        const field = this.checked.configFields.get(expr);
        const read = `${ctx}.Config[${JSON.stringify(field?.name ?? expr.name)}]`;
        const type = this.type(expr);
        return goType(type) === "any" ? read : `${FROM_ANY[type.base] ?? "sdkruntime.ToAny"}(${read})`;
      }
      case "ctx.operation.name":
        return `${ctx}.Operation.Name`;
      case "ctx.operation.method":
        return `${ctx}.Operation.Method`;
      case "ctx.operation.path":
        return `${ctx}.Operation.Path`;
      case "ctx.sdk.name":
        return `${ctx}.SDK.Name`;
      case "ctx.sdk.version":
        return `${ctx}.SDK.Version`;
      case "ctx.sdk.language":
        return `${ctx}.SDK.Language`;
      case "req.method":
        return `${this.expr(expr.object)}.Method`;
      case "req.url":
        return `${this.expr(expr.object)}.URL`;
      case "res.status":
        return `int64(${this.expr(expr.object)}.Status)`;
      case "json.get":
        return `sdkruntime.Must(sdkruntime.JsGet(${this.expr(expr.object)}, ${JSON.stringify(expr.name)}))`;
      case "string.length":
        return `sdkruntime.JsLength(${this.expr(expr.object)})`;
      case "list.length":
        return `int64(len(${this.expr(expr.object)}))`;
      case "error.message":
        return `sdkruntime.JsMessage(${this.expr(expr.object)})`;
      default:
        throw new Error(`internal: unresolved member ${expr.name} at line ${expr.line}`);
    }
  }

  private call(expr: Extract<Expr, { kind: "call" }>): string {
    const builtin = this.checked.builtins.get(expr);
    if (builtin === undefined) throw new Error(`internal: unresolved call at line ${expr.line}`);
    if (builtin === "logic") return `sdkruntime.Must(${this.logicName(this.checked.logicCalls.get(expr)?.name ?? "")}(${logicArgs(this.checked, expr).map(({ value, type }) => this.coerce(value, type)).join(", ")}))`;
    const args = this.args(expr, builtin);
    const ctx = this.param(2);
    const callee = expr.callee;
    const target = (): string => (callee.kind === "member" ? this.expr(callee.object) : "");
    // Milliseconds and TTLs are whole numbers in every target; a fraction is dropped (Java does the same).
    const int = (arg: Expr | undefined): string => {
      if (arg === undefined) return "0";
      const type = this.type(arg);
      return type.base === "float" && !type.nullable ? `int64(${this.expr(arg)})` : this.coerce(arg, { base: "int", nullable: false });
    };
    switch (builtin) {
      case "next":
        return `sdkruntime.Must(${this.param(1)}(${this.coerce(expr.args[0] ?? expr, { base: "request", nullable: false })}))`;
      case "req.header":
      case "res.header":
        return `sdkruntime.FromPtr(${target()}.Header(${args[0] ?? ""}))`;
      case "req.withHeader":
        return `${target()}.WithHeader(${args.join(", ")})`;
      case "req.withoutHeader":
        return `${target()}.WithoutHeader(${args.join(", ")})`;
      case "req.withUrl":
        return `${target()}.WithURL(${args.join(", ")})`;
      case "req.withBody":
        return `${target()}.WithBody([]byte(${args[0] ?? '""'}))`;
      case "req.text":
        return `${target()}.Text()`;
      case "res.text":
        return `${target()}.Text()`;
      case "res.json":
        return `sdkruntime.Must(${target()}.JSON())`;
      case "ctx.clock.now":
        return `${ctx}.Clock.Now()`;
      case "ctx.clock.sleep":
        return `${ctx}.Clock.Sleep(${int(expr.args[0])})`;
      case "ctx.state.get":
        return `${ctx}.State.Get(${args.join(", ")})`;
      case "ctx.state.set": {
        const options = expr.args[2];
        const ttl = options?.kind === "object" ? options.entries[0]?.value : undefined;
        return `${ctx}.State.Set(${args.slice(0, 2).join(", ")}${ttl === undefined ? "" : `, ${int(ttl)}`})`;
      }
      case "ctx.state.setIfAbsent": {
        const options = expr.args[2];
        const ttl = options?.kind === "object" ? options.entries[0]?.value : undefined;
        return `${ctx}.State.SetIfAbsent(${args.slice(0, 2).join(", ")}${ttl === undefined ? "" : `, ${int(ttl)}`})`;
      }
      case "ctx.state.delete":
        return `${ctx}.State.Delete(${args.join(", ")})`;
      case "ctx.state.deleteIf":
        return `${ctx}.State.DeleteIf(${args.join(", ")})`;
      case "ctx.emit": {
        const fields = expr.args[1];
        const value = fields !== undefined && this.type(fields).base === "json" ? `sdkruntime.ToMap(${args[1] ?? ""})` : (args[1] ?? "nil");
        return `${ctx}.Emit(${args[0] ?? ""}, ${value})`;
      }
      case "ctx.request":
        return `${ctx}.Request(${args.join(", ")})`;
      case "ctx.send":
        return `sdkruntime.Must(${ctx}.Send(${this.coerce(expr.args[0] ?? expr, { base: "request", nullable: false })}))`;
      case "Math.min":
      case "Math.max":
        return this.minMax(expr, builtin === "Math.min" ? "Min" : "Max");
      case "Math.floor":
        return `int64(math.Floor(${this.float(expr.args[0] ?? expr)}))`;
      case "Math.ceil":
        return `int64(math.Ceil(${this.float(expr.args[0] ?? expr)}))`;
      case "Math.abs":
        return this.type(expr).base === "int" ? `sdkruntime.AbsInt(${args[0] ?? ""})` : `math.Abs(${this.float(expr.args[0] ?? expr)})`;
      case "Math.random":
        return "rand.Float64()";
      case "String":
        return `sdkruntime.JsStr(${args.join(", ")})`;
      case "Number":
        return `sdkruntime.JsNumber(${args.join(", ")})`;
      case "btoa":
        return `sdkruntime.Must(sdkruntime.JsBtoa(${args.join(", ")}))`;
      case "encodeURIComponent":
        return `sdkruntime.PathSegment(${args.join(", ")})`;
      case "JSON.parse":
        return `sdkruntime.Must(sdkruntime.ParseJSON([]byte(${args.join(", ")})))`;
      case "string.split":
        return `sdkruntime.JsSplit(${target()}, ${args[0] ?? ""})`;
      case "string.startsWith":
        return `sdkruntime.JsStartsWith(${target()}, ${args[0] ?? ""})`;
      case "string.endsWith":
        return `sdkruntime.JsEndsWith(${target()}, ${args[0] ?? ""})`;
      case "string.includes":
        return `sdkruntime.JsIncludes(${target()}, ${args[0] ?? ""})`;
      case "string.indexOf":
        return `sdkruntime.JsIndexOf(${target()}, ${args[0] ?? ""})`;
      case "string.slice":
        return args.length === 1 ? `sdkruntime.JsSliceFrom(${target()}, ${args[0] ?? ""})` : `sdkruntime.JsSlice(${target()}, ${args[0] ?? ""}, ${args[1] ?? ""})`;
      case "string.toLowerCase":
        return `sdkruntime.JsLower(${target()})`;
      case "string.toUpperCase":
        return `sdkruntime.JsUpper(${target()})`;
      case "string.trim":
        return `sdkruntime.JsTrim(${target()})`;
      case "string.replace":
        return `sdkruntime.JsReplaceFirst(${target()}, ${args[0] ?? ""}, ${args[1] ?? ""})`;
      case "string.replaceAll":
        return `sdkruntime.JsReplaceAll(${target()}, ${args[0] ?? ""}, ${args[1] ?? ""})`;
      case "list.join":
        return `sdkruntime.Must(sdkruntime.JsJoin(${target()}, ${args[0] ?? ""}))`;
      case "list.toSorted": {
        const direction = expr.args[0]?.kind === "compare" ? expr.args[0].direction : undefined;
        return direction === undefined ? `sdkruntime.Must(sdkruntime.JsSortStrings(${target()}))` : `sdkruntime.Must(sdkruntime.JsSortNumbers(${target()}, ${direction === "desc"}))`;
      }
      case "randomUUID":
        return "sdkruntime.RandomUUID()";
      case "hmacSha256Hex":
        return `sdkruntime.HmacSha256Hex(${args.join(", ")})`;
      case "hmacSha256Base64":
        return `sdkruntime.HmacSha256Base64(${args.join(", ")})`;
      default:
        throw new Error(`internal: ${builtin} is not a call`);
    }
  }

  private minMax(expr: Extract<Expr, { kind: "call" }>, name: "Min" | "Max"): string {
    const floats = this.type(expr).base === "float";
    const items = expr.args.map((arg) => (floats ? this.float(arg) : this.coerce(arg, { base: "int", nullable: false })));
    return items.slice(1).reduce((acc, item) => `sdkruntime.${name}(${acc}, ${item})`, items[0] ?? "0");
  }
}

/** The Go source of one middleware: `func name(req sdkruntime.Request, next sdkruntime.Next, ctx sdkruntime.Context) (sdkruntime.Response, error)`. */
export function emitGo(checked: Checked, logicName: (name: string) => string = (name) => name): string {
  return new GoEmitter(checked, logicName).run();
}
