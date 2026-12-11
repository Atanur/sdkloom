// Checked subset AST → a static Java method. Integers are long, other numbers double; JSON values are Object.

import type { Expr, Stmt } from "./ast.ts";
import { inputType, logicArgs, STRING_PARAMS, type Builtin, type Checked, type Type } from "./check.ts";

const KEYWORDS = new Set([
  "abstract", "assert", "boolean", "break", "byte", "case", "catch", "char", "class", "const", "continue", "default", "do", "double", "else", "enum",
  "extends", "final", "finally", "float", "for", "goto", "if", "implements", "import", "instanceof", "int", "interface", "long", "native", "new",
  "package", "private", "protected", "public", "return", "short", "static", "strictfp", "super", "switch", "synchronized", "this", "throw",
  "throws", "transient", "try", "void", "volatile", "while", "true", "false", "null", "var", "record", "yield", "Js", "Math", "String",
]);

export function javaName(name: string): string {
  return KEYWORDS.has(name) ? `${name}_` : name;
}

/** The Java type of a checked type. Nullable numbers and booleans are boxed. */
export function javaType(type: Type): string {
  switch (type.base) {
    case "int":
      return type.nullable ? "Long" : "long";
    case "float":
      return type.nullable ? "Double" : "double";
    case "boolean":
      return type.nullable ? "Boolean" : "boolean";
    case "string":
      return "String";
    case "request":
      return "HttpRequest";
    case "response":
      return "HttpResponse";
    case "map":
      return "Map<String, Object>";
    case "list":
      return "List<Object>";
    case "error":
      return "RuntimeException";
    default:
      return "Object";
  }
}

const CAST: Readonly<Partial<Record<Type["base"], string>>> = { int: "Long", float: "Double", boolean: "Boolean", string: "String" };

class JavaEmitter {
  private readonly lines: string[] = [];
  private readonly checked: Checked;
  private readonly param: (index: 0 | 1 | 2) => string;

  private readonly logicName: (name: string) => string;

  constructor(checked: Checked, logicName: (name: string) => string) {
    this.checked = checked;
    this.logicName = logicName;
    this.param = (index) => javaName(checked.fn.params[index]);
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
    const logic = this.checked.logic;
    if (logic === undefined) {
      this.line(0, `static HttpResponse ${javaName(this.checked.fn.name)}(HttpRequest ${this.param(0)}, Next ${this.param(1)}, Context ${this.param(2)}) {`);
    } else {
      const params = logic.input.map((field) => `${javaType(inputType(field))} ${javaName(field.name)}`).join(", ");
      this.line(0, `static ${javaType(logic.returns)} ${javaName(this.checked.fn.name)}(${params}) {`);
    }
    this.block(this.checked.fn.body, 1);
    this.line(0, "}");
    return `${this.lines.join("\n")}\n`;
  }

  private block(statements: readonly Stmt[], depth: number): void {
    statements.forEach((statement) => this.statement(statement, depth));
  }

  /** A statement as it appears in a for header: no trailing semicolon. */
  private simple(statement: Stmt): string {
    if (statement.kind === "let") {
      const type = this.checked.declarations.get(statement);
      if (type === undefined) throw new Error("internal: undeclared variable");
      return `${statement.constant ? "final " : ""}${javaType(type)} ${javaName(statement.name)} = ${this.coerce(statement.init, type)}`;
    }
    if (statement.kind === "assign") return `${javaName(statement.name)} ${statement.op} ${this.expr(statement.value)}`;
    if (statement.kind === "expression") return this.expr(statement.value);
    throw new Error(`internal: ${statement.kind} in a for header`);
  }

  private statement(statement: Stmt, depth: number): void {
    switch (statement.kind) {
      case "let":
      case "assign":
      case "expression":
        return this.line(depth, `${this.simple(statement)};`);
      case "if": {
        this.line(depth, `if (${this.expr(statement.test)}) {`);
        this.block(statement.then, depth + 1);
        let otherwise = statement.otherwise;
        while (otherwise !== undefined && otherwise.length === 1 && otherwise[0]?.kind === "if") {
          const nested: Extract<Stmt, { kind: "if" }> = otherwise[0];
          this.line(depth, `} else if (${this.expr(nested.test)}) {`);
          this.block(nested.then, depth + 1);
          otherwise = nested.otherwise;
        }
        if (otherwise !== undefined) {
          this.line(depth, "} else {");
          this.block(otherwise, depth + 1);
        }
        return this.line(depth, "}");
      }
      case "for": {
        const init = statement.init === undefined ? "" : this.simple(statement.init);
        const update = statement.update === undefined ? "" : this.simple(statement.update);
        this.line(depth, `for (${init}; ${this.expr(statement.test)}; ${update}) {`);
        this.block(statement.body, depth + 1);
        return this.line(depth, "}");
      }
      case "forOf": {
        const name = javaName(statement.name);
        const strings = this.checked.declarations.get(statement)?.base === "string";
        this.line(depth, `for (Object ${strings ? `${name}$item` : name} : Js.iterate(${this.expr(statement.iterable)})) {`);
        if (strings) this.line(depth + 1, `final String ${name} = (String) ${name}$item;`);
        this.block(statement.body, depth + 1);
        return this.line(depth, "}");
      }
      case "while":
        this.line(depth, `while (${this.expr(statement.test)}) {`);
        this.block(statement.body, depth + 1);
        return this.line(depth, "}");
      case "break":
        return this.line(depth, "break;");
      case "return":
        return this.line(depth, `return ${this.checked.logic === undefined ? this.expr(statement.value) : this.coerce(statement.value, this.checked.logic.returns)};`);
      case "throw":
        return this.line(depth, `throw new IllegalStateException(${this.expr(statement.message)});`);
      case "try":
        this.line(depth, "try {");
        this.block(statement.body, depth + 1);
        this.line(depth, `} catch (RuntimeException ${javaName(statement.param)}) {`);
        this.block(statement.handler, depth + 1);
        return this.line(depth, "}");
    }
  }

  /** An expression for a slot of the given type: JSON values are cast, integers widen to double. */
  private coerce(expr: Expr, target: Type): string {
    const actual = this.type(expr);
    const value = this.expr(expr);
    if (actual.base === "json" && target.base !== "json") return `((${CAST[target.base] ?? javaType(target)}) ${value})`;
    if (actual.base === "int" && target.base === "float") return `((double) ${value})`;
    return value;
  }

  private text(expr: Expr): string {
    const type = this.type(expr);
    return type.base === "string" ? this.expr(expr) : `Js.str(${this.expr(expr)})`;
  }

  private long(expr: Expr): string {
    return this.type(expr).base === "int" ? this.expr(expr) : `((long) ${this.expr(expr)})`;
  }

  private args(expr: Extract<Expr, { kind: "call" }>, builtin: Builtin): string[] {
    const strings = STRING_PARAMS[builtin] ?? [];
    return expr.args.map((arg, index) => (arg.kind === "compare" ? "" : strings.includes(index) && this.type(arg).base !== "string" ? this.text(arg) : this.expr(arg)));
  }

  expr(expr: Expr): string {
    switch (expr.kind) {
      case "number":
        if (expr.integer) return `${expr.value}L`;
        return /[.eE]/.test(String(expr.value)) ? String(expr.value) : `${expr.value}.0`;
      case "string":
        return JSON.stringify(expr.value).replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");
      case "template": {
        const parts = expr.parts.map((part) => (typeof part === "string" ? this.expr({ kind: "string", line: expr.line, value: part }) : this.text(part)));
        return parts.length === 0 ? '""' : `(${parts.join(" + ")})`;
      }
      case "boolean":
        return String(expr.value);
      case "null":
        return "null";
      case "name":
        return javaName(expr.name);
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
        return `(${this.expr(expr.left)} != null ? ${this.coerce(expr.left, type)} : ${this.coerce(expr.right, type)})`;
      }
      case "conditional": {
        const type = this.type(expr);
        return `(${this.expr(expr.test)} ? ${this.coerce(expr.then, type)} : ${this.coerce(expr.otherwise, type)})`;
      }
      case "object":
        return `Js.map(${expr.entries.flatMap((entry) => [this.expr({ kind: "string", line: expr.line, value: entry.key }), this.expr(entry.value)]).join(", ")})`;
      case "array":
        return `Js.list(${expr.items.map((item) => this.expr(item)).join(", ")})`;
      case "compare":
        throw new Error(`internal: a comparison is only read by toSorted (line ${expr.line})`);
    }
  }

  private binary(expr: Extract<Expr, { kind: "binary" }>): string {
    const left = this.type(expr.left);
    const right = this.type(expr.right);
    const a = this.expr(expr.left);
    const b = this.expr(expr.right);
    const primitive = (type: Type): boolean => !type.nullable && (type.base === "int" || type.base === "float" || type.base === "boolean");
    switch (expr.op) {
      case "===":
      case "!==": {
        const negate = expr.op === "!==" ? "!" : "";
        if (expr.right.kind === "null") return `(${a} ${negate === "" ? "==" : "!="} null)`;
        if (expr.left.kind === "null") return `(${b} ${negate === "" ? "==" : "!="} null)`;
        if (primitive(left) && primitive(right)) return `(${a} ${negate === "" ? "==" : "!="} ${b})`;
        return `(${negate}Js.same(${a}, ${b}))`;
      }
      case "+":
        if (left.base === "string" || right.base === "string") return `(${this.text(expr.left)} + ${this.text(expr.right)})`;
        return `(${a} + ${b})`;
      case "/":
        return left.base === "int" && right.base === "int" ? `((double) ${a} / ${b})` : `(${a} / ${b})`;
      case "**":
        return `Math.pow(${a}, ${b})`;
      default:
        return `(${a} ${expr.op} ${b})`;
    }
  }

  private member(expr: Extract<Expr, { kind: "member" }>): string {
    const builtin = this.checked.builtins.get(expr);
    const ctx = this.param(2);
    switch (builtin) {
      case "input":
        return javaName(this.checked.configFields.get(expr)?.name ?? expr.name);
      case "ctx.config": {
        const field = this.checked.configFields.get(expr);
        const cast = CAST[this.type(expr).base];
        const read = `${ctx}.config().get(${JSON.stringify(field?.name ?? expr.name)})`;
        return cast === undefined ? read : `((${cast}) ${read})`;
      }
      case "ctx.operation.name":
      case "ctx.operation.method":
      case "ctx.operation.path":
        return `${ctx}.operation().${expr.name}()`;
      case "ctx.sdk.name":
      case "ctx.sdk.version":
      case "ctx.sdk.language":
        return `${ctx}.sdk().${expr.name}()`;
      case "req.method":
      case "req.url":
        return `${this.expr(expr.object)}.${expr.name}()`;
      case "res.status":
        return `((long) ${this.expr(expr.object)}.status())`;
      case "json.get":
        return `Js.get(${this.expr(expr.object)}, ${JSON.stringify(expr.name)})`;
      case "string.length":
        return `((long) ${this.expr(expr.object)}.length())`;
      case "list.length":
        return `((long) ${this.expr(expr.object)}.size())`;
      case "error.message":
        return `String.valueOf(${this.expr(expr.object)}.getMessage())`;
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
    const method = expr.callee.kind === "member" ? expr.callee.name : "";
    switch (builtin) {
      case "next":
        return `${this.param(1)}.call(${args.join(", ")})`;
      case "req.header":
      case "req.withHeader":
      case "req.withoutHeader":
      case "req.withUrl":
      case "res.header":
      case "res.text":
      case "res.json":
        return `${target()}.${method}(${args.join(", ")})`;
      case "req.withBody":
        return `${target()}.withBody(Js.utf8(${args[0] ?? '""'}))`;
      case "req.text":
        return `${target()}.text()`;
      case "ctx.clock.now":
        return `${ctx}.clock().now()`;
      case "ctx.clock.sleep":
        return `${ctx}.clock().sleep(${this.long(expr.args[0] ?? expr)})`;
      case "ctx.state.get":
        return `${ctx}.state().get(${args.join(", ")})`;
      case "ctx.state.set": {
        const options = expr.args[2];
        const ttl = options?.kind === "object" ? options.entries[0]?.value : undefined;
        return `${ctx}.state().set(${args.slice(0, 2).join(", ")}${ttl === undefined ? "" : `, ${this.long(ttl)}`})`;
      }
      case "ctx.state.setIfAbsent": {
        const options = expr.args[2];
        const ttl = options?.kind === "object" ? options.entries[0]?.value : undefined;
        return `${ctx}.state().setIfAbsent(${args.slice(0, 2).join(", ")}${ttl === undefined ? "" : `, ${this.long(ttl)}`})`;
      }
      case "ctx.state.delete":
        return `${ctx}.state().delete(${args.join(", ")})`;
      case "ctx.state.deleteIf":
        return `${ctx}.state().deleteIf(${args.join(", ")})`;
      case "ctx.emit": {
        const fields = expr.args[1];
        const value = fields !== undefined && this.type(fields).base === "json" ? `Js.asMap(${args[1] ?? ""})` : (args[1] ?? "");
        return `${ctx}.emit(${args[0] ?? ""}, ${value})`;
      }
      case "ctx.request":
        return `${ctx}.request(${args.join(", ")})`;
      case "ctx.send":
        return `${ctx}.send(${args.join(", ")})`;
      case "Math.min":
      case "Math.max": {
        const name = builtin === "Math.min" ? "min" : "max";
        return args.slice(1).reduce((acc, arg) => `Math.${name}(${acc}, ${arg})`, args[0] ?? "");
      }
      case "Math.floor":
        return `((long) Math.floor(${args.join(", ")}))`;
      case "Math.ceil":
        return `((long) Math.ceil(${args.join(", ")}))`;
      case "Math.abs":
        return `Math.abs(${args.join(", ")})`;
      case "Math.random":
        return "Math.random()";
      case "String":
        return `Js.str(${args.join(", ")})`;
      case "Number":
        return `Js.number(${args.join(", ")})`;
      case "btoa":
        return `Js.btoa(${args.join(", ")})`;
      case "encodeURIComponent":
        return `Js.encodeURIComponent(${args.join(", ")})`;
      case "JSON.parse":
        return `Json.parse(${args.join(", ")})`;
      case "string.split":
        return `Js.split(${target()}, ${args[0] ?? ""})`;
      case "string.startsWith":
      case "string.endsWith":
        return `${target()}.${method}(${args[0] ?? ""})`;
      case "string.includes":
        return `${target()}.contains(${args[0] ?? ""})`;
      case "string.indexOf":
        return `((long) ${target()}.indexOf(${args[0] ?? ""}))`;
      case "string.slice":
        return `Js.slice(${[target(), ...args].join(", ")})`;
      case "string.toLowerCase":
      case "string.toUpperCase":
        return `${target()}.${method}(java.util.Locale.ROOT)`;
      case "string.trim":
        return `Js.trim(${target()})`;
      case "string.replace":
        return `Js.replaceFirst(${target()}, ${args[0] ?? ""}, ${args[1] ?? ""})`;
      case "string.replaceAll":
        return `${target()}.replace(${args[0] ?? ""}, ${args[1] ?? ""})`;
      case "list.join":
        return `Js.join(${target()}, ${args[0] ?? ""})`;
      case "list.toSorted": {
        const direction = expr.args[0]?.kind === "compare" ? expr.args[0].direction : undefined;
        return direction === undefined ? `Js.sortStrings(${target()})` : `Js.sortNumbers(${target()}, ${direction === "desc"})`;
      }
      case "randomUUID":
        return "Js.randomUUID()";
      case "hmacSha256Hex":
        return `Js.hmacSha256Hex(${args.join(", ")})`;
      case "hmacSha256Base64":
        return `Js.hmacSha256Base64(${args.join(", ")})`;
      default:
        throw new Error(`internal: ${builtin} is not a call`);
    }
  }
}

/** The Java source of one middleware: `static HttpResponse name(HttpRequest req, Next next, Context ctx) { … }`. */
export function emitJava(checked: Checked, logicName: (name: string) => string = (name) => name): string {
  return new JavaEmitter(checked, logicName).run();
}
