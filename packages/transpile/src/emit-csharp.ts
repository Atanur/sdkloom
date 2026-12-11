// Checked subset AST → an async static C# method. Integers are long, other numbers double; values that may be absent,
// and JSON, are Json. try/catch, loops and break are C#'s own; next, ctx.send and ctx.clock.sleep are awaited without
// capturing the caller's SynchronizationContext, so a caller that blocks on the task cannot deadlock.

import type { Expr, Stmt } from "./ast.ts";
import { inputType, logicArgs, STRING_PARAMS, type Builtin, type Checked, type Type } from "./check.ts";

const KEYWORDS = new Set([
  "abstract", "as", "base", "bool", "break", "byte", "case", "catch", "char", "checked", "class", "const", "continue", "decimal", "default",
  "delegate", "do", "double", "else", "enum", "event", "explicit", "extern", "false", "finally", "fixed", "float", "for", "foreach", "goto",
  "if", "implicit", "in", "int", "interface", "internal", "is", "lock", "long", "namespace", "new", "null", "object", "operator", "out",
  "override", "params", "private", "protected", "public", "readonly", "ref", "return", "sbyte", "sealed", "short", "sizeof", "stackalloc",
  "static", "string", "struct", "switch", "this", "throw", "true", "try", "typeof", "uint", "ulong", "unchecked", "unsafe", "ushort", "using",
  "virtual", "void", "volatile", "while", "await", "async", "var", "dynamic", "value", "nameof", "when",
  // names the emitted code uses
  "Json", "Js", "Math", "HttpRequest", "HttpResponse", "Context", "Next", "Task", "Exception", "SdkException", "OperationCanceledException",
]);

export function csharpName(name: string): string {
  return KEYWORDS.has(name) ? `${name}_` : name;
}

/** The C# type of a checked type: anything that may be absent, lists, maps and JSON are Json. */
export function csharpType(type: Type): string {
  if (type.nullable) return "Json";
  switch (type.base) {
    case "int":
      return "long";
    case "float":
      return "double";
    case "boolean":
      return "bool";
    case "string":
      return "string";
    case "request":
      return "HttpRequest";
    case "response":
      return "HttpResponse";
    case "error":
      return "Exception";
    default:
      return "Json";
  }
}

/** kit helper turning a Json into the concrete type, failing like a JavaScript TypeError. */
const FROM_JSON: Readonly<Partial<Record<Type["base"], string>>> = {
  int: "Js.ToLong",
  float: "Js.ToDouble",
  string: "Js.ToStr",
  boolean: "Js.ToBool",
  map: "Js.ToObject",
};

const CSHARP_STRING_METHODS: Readonly<Partial<Record<Builtin, string>>> = {
  "string.split": "Split",
  "string.startsWith": "StartsWith",
  "string.endsWith": "EndsWith",
  "string.includes": "Includes",
  "string.indexOf": "IndexOf",
  "string.slice": "Slice",
  "string.replace": "ReplaceFirst",
  "string.replaceAll": "ReplaceAll",
};

/** A C# string literal; everything outside printable ASCII is a \u escape. */
export function csharpString(text: string): string {
  let out = '"';
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (char === '"') out += '\\"';
    else if (char === "\\") out += "\\\\";
    else if (char === "\n") out += "\\n";
    else if (char === "\r") out += "\\r";
    else if (char === "\t") out += "\\t";
    else if (code >= 0x20 && code < 0x7f) out += char;
    else
      out += [...String.fromCodePoint(code)]
        .flatMap((unit) => Array.from({ length: unit.length }, (_, index) => unit.charCodeAt(index)))
        .map((unit) => `\\u${unit.toString(16).padStart(4, "0")}`)
        .join("");
  }
  return `${out}"`;
}

class CSharpEmitter {
  private readonly lines: string[] = [];
  private readonly checked: Checked;
  private readonly param: (index: 0 | 1 | 2) => string;
  private temps = 0;

  private readonly logicName: (name: string) => string;

  constructor(checked: Checked, logicName: (name: string) => string) {
    this.checked = checked;
    this.logicName = logicName;
    this.param = (index) => csharpName(checked.fn.params[index]);
  }

  private type(expr: Expr): Type {
    const type = this.checked.types.get(expr);
    if (type === undefined) throw new Error(`internal: no type for ${expr.kind} at line ${expr.line}`);
    return type;
  }

  private line(depth: number, text: string): void {
    this.lines.push(`${"    ".repeat(depth)}${text}`);
  }

  run(): string {
    const fn = this.checked.fn;
    const logic = this.checked.logic;
    if (logic === undefined) {
      this.line(0, `public static async Task<HttpResponse> ${csharpName(fn.name)}(HttpRequest ${this.param(0)}, Next ${this.param(1)}, Context ${this.param(2)})`);
    } else {
      const params = logic.input.map((field) => `${csharpType(inputType(field))} ${csharpName(field.name)}`).join(", ");
      this.line(0, `public static ${csharpType(logic.returns)} ${csharpName(fn.name)}(${params})`);
    }
    this.line(0, "{");
    this.block(fn.body, 1);
    const last = fn.body.at(-1);
    if (last?.kind !== "return" && last?.kind !== "throw") this.line(1, 'throw new SdkException("sdkloom: the function ended without a return");');
    this.line(0, "}");
    return `${this.lines.join("\n")}\n`;
  }

  private block(statements: readonly Stmt[], depth: number): void {
    statements.forEach((statement) => this.statement(statement, depth));
  }

  private variableType(name: string, line: number): Type {
    for (const [statement, type] of this.checked.declarations) {
      if ((statement.kind === "let" || statement.kind === "forOf" || statement.kind === "try") && (statement.kind === "try" ? statement.param : statement.name) === name) return type;
    }
    throw new Error(`internal: unknown variable ${name} at line ${line}`);
  }

  /** A statement as it appears in a for header: no trailing semicolon. */
  private simple(statement: Stmt): string {
    switch (statement.kind) {
      case "let": {
        const type = this.checked.declarations.get(statement);
        if (type === undefined) throw new Error("internal: undeclared variable");
        return `${csharpType(type)} ${csharpName(statement.name)} = ${this.coerce(statement.init, type)}`;
      }
      case "assign": {
        const target = this.variableType(statement.name, statement.line);
        const name = csharpName(statement.name);
        if (statement.op === "=") return `${name} = ${this.coerce(statement.value, target)}`;
        if (target.base === "string") return `${name} += ${this.text(statement.value)}`;
        return `${name} ${statement.op} ${this.coerce(statement.value, target)}`;
      }
      case "expression":
        return this.isUnit(statement.value) ? this.expr(statement.value) : `_ = ${this.expr(statement.value)}`;
      default:
        throw new Error(`internal: ${statement.kind} in a for header`);
    }
  }

  private statement(statement: Stmt, depth: number): void {
    switch (statement.kind) {
      case "let":
      case "assign":
      case "expression":
        return this.line(depth, `${this.simple(statement)};`);
      case "if":
        return this.ifStatement(statement, depth);
      case "for": {
        const init = statement.init === undefined ? "" : this.simple(statement.init);
        const update = statement.update === undefined ? "" : this.simple(statement.update);
        this.line(depth, `for (${init}; ${this.expr(statement.test)}; ${update})`);
        return this.body(statement.body, depth);
      }
      case "forOf": {
        const name = csharpName(statement.name);
        if (this.checked.declarations.get(statement)?.base !== "string") {
          this.line(depth, `foreach (var ${name} in Js.ToList(${this.expr(statement.iterable)}))`);
          return this.body(statement.body, depth);
        }
        this.line(depth, `foreach (var ${name}__raw in Js.ToList(${this.expr(statement.iterable)}))`);
        this.line(depth, "{");
        this.line(depth + 1, `var ${name} = Js.ToStr(${name}__raw);`);
        this.block(statement.body, depth + 1);
        return this.line(depth, "}");
      }
      case "while":
        this.line(depth, `while (${this.expr(statement.test)})`);
        return this.body(statement.body, depth);
      case "break":
        return this.line(depth, "break;");
      case "return":
        return this.line(depth, `return ${this.coerce(statement.value, this.checked.logic?.returns ?? { base: "response", nullable: false })};`);
      case "throw":
        return this.line(depth, `throw new SdkException(${this.text(statement.message)});`);
      case "try":
        this.line(depth, "try");
        this.body(statement.body, depth);
        // Cancelling the call is not an error a middleware handles.
        this.line(depth, `catch (Exception ${csharpName(statement.param)}) when (!(${csharpName(statement.param)} is OperationCanceledException))`);
        return this.body(statement.handler, depth);
    }
  }

  private body(statements: readonly Stmt[], depth: number): void {
    this.line(depth, "{");
    this.block(statements, depth + 1);
    this.line(depth, "}");
  }

  private isUnit(expr: Expr): boolean {
    const inner = expr.kind === "await" ? expr.value : expr;
    if (inner.kind !== "call") return false;
    return ["ctx.clock.sleep", "ctx.state.set", "ctx.state.delete", "ctx.state.deleteIf", "ctx.emit"].includes(this.checked.builtins.get(inner) ?? "");
  }

  private ifStatement(statement: Extract<Stmt, { kind: "if" }>, depth: number): void {
    this.line(depth, `if (${this.expr(statement.test)})`);
    this.body(statement.then, depth);
    let otherwise = statement.otherwise;
    while (otherwise !== undefined && otherwise.length === 1 && otherwise[0]?.kind === "if") {
      const nested: Extract<Stmt, { kind: "if" }> = otherwise[0];
      this.line(depth, `else if (${this.expr(nested.test)})`);
      this.body(nested.then, depth);
      otherwise = nested.otherwise;
    }
    if (otherwise !== undefined) {
      this.line(depth, "else");
      this.body(otherwise, depth);
    }
  }

  /** An expression for a slot of the given type. */
  private coerce(expr: Expr, target: Type): string {
    if (expr.kind === "null") return "Json.Null";
    const from = csharpType(this.type(expr));
    const to = csharpType(target);
    const value = this.expr(expr);
    if (from === to) return value;
    if (to === "Json") return `((Json)${value})`;
    if (from === "Json") return `${FROM_JSON[target.base] ?? ""}(${value})`;
    if (from === "long" && to === "double") return `((double)${value})`;
    return value;
  }

  private json(expr: Expr): string {
    return this.coerce(expr, { base: "json", nullable: true });
  }

  private float(expr: Expr): string {
    return this.coerce(expr, { base: "float", nullable: false });
  }

  private int(expr: Expr | undefined): string {
    if (expr === undefined) return "0L";
    const type = this.type(expr);
    // Milliseconds and TTLs are whole numbers in every target; a fraction is dropped.
    return type.base === "float" && !type.nullable ? `((long)${this.expr(expr)})` : this.coerce(expr, { base: "int", nullable: false });
  }

  private text(expr: Expr): string {
    const type = this.type(expr);
    return type.base === "string" && !type.nullable ? this.expr(expr) : `Js.Str(${this.expr(expr)})`;
  }

  private args(expr: Extract<Expr, { kind: "call" }>, builtin: Builtin): string[] {
    const strings = STRING_PARAMS[builtin] ?? [];
    return expr.args.map((arg, index) => (arg.kind === "compare" ? "" : strings.includes(index) ? this.text(arg) : this.expr(arg)));
  }

  expr(expr: Expr): string {
    switch (expr.kind) {
      case "number":
        if (expr.integer) return `${expr.value}L`;
        return /[.eE]/.test(String(expr.value)) ? String(expr.value) : `${expr.value}.0`;
      case "string":
        return csharpString(expr.value);
      case "template": {
        const parts = expr.parts.map((part) => (typeof part === "string" ? csharpString(part) : this.text(part)));
        return parts.length === 0 ? '""' : `(${parts.join(" + ")})`;
      }
      case "boolean":
        return String(expr.value);
      case "null":
        return "Json.Null";
      case "name":
        return csharpName(expr.name);
      case "member":
        return this.member(expr);
      case "call":
        return this.call(expr);
      case "await":
        return this.expr(expr.value);
      case "unary":
        return `(${expr.op}${this.expr(expr.value)})`;
      case "binary":
        return this.binary(expr);
      case "logical": {
        if (expr.op !== "??") return `(${this.expr(expr.left)} ${expr.op} ${this.expr(expr.right)})`;
        const type = this.type(expr);
        if (csharpType(this.type(expr.left)) !== "Json") return this.coerce(expr.left, type);
        this.temps += 1;
        const temp = `value${this.temps}_`;
        const read = csharpType(type) === "Json" ? temp : `${FROM_JSON[type.base] ?? ""}(${temp})`;
        return `(${this.expr(expr.left)} is var ${temp} && !${temp}.IsNull ? ${read} : ${this.coerce(expr.right, type)})`;
      }
      case "conditional": {
        const type = this.type(expr);
        return `(${this.expr(expr.test)} ? ${this.coerce(expr.then, type)} : ${this.coerce(expr.otherwise, type)})`;
      }
      case "object":
        return `Json.Object(${expr.entries.map((entry) => `(${csharpString(entry.key)}, ${this.json(entry.value)})`).join(", ")})`;
      case "array":
        return `Json.Array(${expr.items.map((item) => this.json(item)).join(", ")})`;
      case "compare":
        throw new Error(`internal: a comparison is only read by toSorted (line ${expr.line})`);
    }
  }

  private binary(expr: Extract<Expr, { kind: "binary" }>): string {
    const left = this.type(expr.left);
    const right = this.type(expr.right);
    const floats = left.base === "float" || right.base === "float";
    const number = (side: Expr): string => (floats ? this.float(side) : this.coerce(side, { base: "int", nullable: false }));
    switch (expr.op) {
      case "===":
      case "!==":
        return this.equality(expr, left, right);
      case "+":
        if (left.base === "string" || right.base === "string") return `(${this.text(expr.left)} + ${this.text(expr.right)})`;
        return `(${number(expr.left)} + ${number(expr.right)})`;
      case "/":
        return `Js.Div(${this.float(expr.left)}, ${this.float(expr.right)})`;
      case "**":
        return `Js.Pow(${this.float(expr.left)}, ${this.float(expr.right)})`;
      case "%":
        return floats ? `(${this.float(expr.left)} % ${this.float(expr.right)})` : `Js.Rem(${number(expr.left)}, ${number(expr.right)})`;
      default:
        if (left.base === "string" && right.base === "string") return `(string.CompareOrdinal(${this.text(expr.left)}, ${this.text(expr.right)}) ${expr.op} 0)`;
        return `(${number(expr.left)} ${expr.op} ${number(expr.right)})`;
    }
  }

  private equality(expr: Extract<Expr, { kind: "binary" }>, left: Type, right: Type): string {
    const equal = expr.op === "===";
    const other = expr.right.kind === "null" ? { type: left, side: expr.left } : expr.left.kind === "null" ? { type: right, side: expr.right } : undefined;
    if (other !== undefined) {
      // A value C# knows is present is never null.
      if (csharpType(other.type) !== "Json") return equal ? "false" : "true";
      return `(${equal ? "" : "!"}${this.expr(other.side)}.IsNull)`;
    }
    const numeric = (type: Type): boolean => !type.nullable && (type.base === "int" || type.base === "float");
    const plain = (type: Type): boolean => numeric(type) || (!type.nullable && (type.base === "boolean" || type.base === "string"));
    if (plain(left) && plain(right) && (left.base === right.base || (numeric(left) && numeric(right)))) {
      const floats = left.base === "float" || right.base === "float";
      const side = (code: Expr): string => (floats ? this.float(code) : this.expr(code));
      return `(${side(expr.left)} ${equal ? "==" : "!="} ${side(expr.right)})`;
    }
    return `(${equal ? "" : "!"}Js.Same(${this.json(expr.left)}, ${this.json(expr.right)}))`;
  }

  private member(expr: Extract<Expr, { kind: "member" }>): string {
    const builtin = this.checked.builtins.get(expr);
    const ctx = this.param(2);
    switch (builtin) {
      case "input":
        return csharpName(this.checked.configFields.get(expr)?.name ?? expr.name);
      case "ctx.config": {
        const field = this.checked.configFields.get(expr);
        const read = `${ctx}.Config(${csharpString(field?.name ?? expr.name)})`;
        const type = this.type(expr);
        return csharpType(type) === "Json" ? read : `${FROM_JSON[type.base] ?? ""}(${read})`;
      }
      case "ctx.operation.name":
      case "ctx.operation.method":
      case "ctx.operation.path":
        return `${ctx}.Operation.${pascal(expr.name)}`;
      case "ctx.sdk.name":
      case "ctx.sdk.version":
      case "ctx.sdk.language":
        return `${ctx}.Sdk.${pascal(expr.name)}`;
      case "req.method":
      case "req.url":
        return `${this.expr(expr.object)}.${pascal(expr.name)}`;
      case "res.status":
        return `((long)${this.expr(expr.object)}.Status)`;
      case "json.get":
        return `Js.Get(${this.expr(expr.object)}, ${csharpString(expr.name)})`;
      case "string.length":
        return `((long)${this.expr(expr.object)}.Length)`;
      case "list.length":
        return `Js.Count(${this.expr(expr.object)})`;
      case "error.message":
        return `Js.Message(${this.expr(expr.object)})`;
      default:
        throw new Error(`internal: unresolved member ${expr.name} at line ${expr.line}`);
    }
  }

  private call(expr: Extract<Expr, { kind: "call" }>): string {
    const builtin = this.checked.builtins.get(expr);
    if (builtin === undefined) throw new Error(`internal: unresolved call at line ${expr.line}`);
    if (builtin === "logic") return `${this.logicName(this.checked.logicCalls.get(expr)?.name ?? "")}(${logicArgs(this.checked, expr).map(({ value, type }) => this.coerce(value, type)).join(", ")})`;
    const args = this.args(expr, builtin);
    const ctx = this.param(2);
    const callee = expr.callee;
    const target = (): string => (callee.kind === "member" ? this.expr(callee.object) : "");
    const request = (arg: Expr | undefined): string => (arg === undefined ? "" : this.coerce(arg, { base: "request", nullable: false }));
    switch (builtin) {
      case "next":
        return `(await ${this.param(1)}(${request(expr.args[0])}).ConfigureAwait(false))`;
      case "req.header":
      case "res.header":
        return `((Json)${target()}.Header(${args[0] ?? ""}))`;
      case "req.withHeader":
        return `${target()}.WithHeader(${args[0] ?? ""}, ${args[1] ?? ""})`;
      case "req.withoutHeader":
        return `${target()}.WithoutHeader(${args[0] ?? ""})`;
      case "req.withUrl":
        return `${target()}.WithUrl(${args[0] ?? ""})`;
      case "req.withBody":
        return `${target()}.WithBody(Js.Utf8(${args[0] ?? '""'}))`;
      case "req.text":
        return `${target()}.Text()`;
      case "res.text":
        return `${target()}.Text()`;
      case "res.json":
        return `${target()}.Json()`;
      case "ctx.clock.now":
        return `${ctx}.Clock.Now()`;
      case "ctx.clock.sleep":
        return `await ${ctx}.Sleep(${this.int(expr.args[0])}).ConfigureAwait(false)`;
      case "ctx.state.get":
        return `${ctx}.State.Get(${args[0] ?? ""})`;
      case "ctx.state.set": {
        const options = expr.args[2];
        const ttl = options?.kind === "object" ? options.entries[0]?.value : undefined;
        const value = expr.args[1] === undefined ? "Json.Null" : this.json(expr.args[1]);
        return `${ctx}.State.Set(${args[0] ?? ""}, ${value}${ttl === undefined ? "" : `, ${this.int(ttl)}`})`;
      }
      case "ctx.state.setIfAbsent": {
        const options = expr.args[2];
        const ttl = options?.kind === "object" ? options.entries[0]?.value : undefined;
        const value = expr.args[1] === undefined ? "Json.Null" : this.json(expr.args[1]);
        return `${ctx}.State.SetIfAbsent(${args[0] ?? ""}, ${value}${ttl === undefined ? "" : `, ${this.int(ttl)}`})`;
      }
      case "ctx.state.delete":
        return `${ctx}.State.Delete(${args[0] ?? ""})`;
      case "ctx.state.deleteIf":
        return `${ctx}.State.DeleteIf(${args[0] ?? ""}, ${args[1] ?? ""})`;
      case "ctx.emit": {
        const fields = expr.args[1];
        const value = fields === undefined ? "Json.Object()" : this.type(fields).base === "json" ? `Js.ToObject(${args[1] ?? ""})` : (args[1] ?? "");
        return `${ctx}.Emit(${args[0] ?? ""}, ${value})`;
      }
      case "ctx.request":
        return `${ctx}.Request(${args[0] ?? ""}, ${args[1] ?? ""})`;
      case "ctx.send":
        return `(await ${ctx}.Send(${request(expr.args[0])}).ConfigureAwait(false))`;
      case "Math.min":
      case "Math.max": {
        const name = builtin === "Math.min" ? "Min" : "Max";
        const floats = this.type(expr).base === "float";
        const items = expr.args.map((arg) => (floats ? this.float(arg) : this.coerce(arg, { base: "int", nullable: false })));
        return items.slice(1).reduce((acc, item) => `Math.${name}(${acc}, ${item})`, items[0] ?? "0L");
      }
      case "Math.floor":
        return `((long)Math.Floor(${this.float(expr.args[0] ?? expr)}))`;
      case "Math.ceil":
        return `((long)Math.Ceiling(${this.float(expr.args[0] ?? expr)}))`;
      case "Math.abs":
        return this.type(expr).base === "int" ? `Math.Abs(${this.coerce(expr.args[0] ?? expr, { base: "int", nullable: false })})` : `Math.Abs(${this.float(expr.args[0] ?? expr)})`;
      case "Math.random":
        return "Js.Random()";
      case "String":
        return `Js.Str(${this.expr(expr.args[0] ?? expr)})`;
      case "Number":
        return `Js.Number(${args[0] ?? ""})`;
      case "btoa":
        return `Js.Btoa(${args[0] ?? ""})`;
      case "encodeURIComponent":
        return `Url.PathSegment(${args[0] ?? ""})`;
      case "JSON.parse":
        return `Json.Parse(${args.join(", ")})`;
      case "string.split":
      case "string.startsWith":
      case "string.endsWith":
      case "string.includes":
      case "string.indexOf":
      case "string.slice":
      case "string.replace":
      case "string.replaceAll":
        return `Js.${CSHARP_STRING_METHODS[builtin]}(${[target(), ...args].join(", ")})`;
      case "string.toLowerCase":
        return `Js.Lower(${target()})`;
      case "string.toUpperCase":
        return `Js.Upper(${target()})`;
      case "string.trim":
        return `Js.Trim(${target()})`;
      case "list.join":
        return `Js.Join(${target()}, ${args[0] ?? ""})`;
      case "list.toSorted": {
        const direction = expr.args[0]?.kind === "compare" ? expr.args[0].direction : undefined;
        return direction === undefined ? `Js.SortStrings(${target()})` : `Js.SortNumbers(${target()}, ${direction === "desc"})`;
      }
      case "randomUUID":
        return "Js.RandomUuid()";
      case "hmacSha256Hex":
        return `Js.HmacSha256Hex(${args.join(", ")})`;
      case "hmacSha256Base64":
        return `Js.HmacSha256Base64(${args.join(", ")})`;
      default:
        throw new Error(`internal: ${builtin} is not a call`);
    }
  }
}

function pascal(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** The C# source of one middleware: `public static async Task<HttpResponse> name(HttpRequest req, Next next, Context ctx)`. */
export function emitCSharp(checked: Checked, logicName: (name: string) => string = (name) => name): string {
  return new CSharpEmitter(checked, logicName).run();
}
