// Checked subset AST → a Python function. Every subexpression is parenthesized, so precedence never differs.

import type { Expr, Stmt } from "./ast.ts";
import { logicArgs, STRING_PARAMS, type Builtin, type Checked, type Type } from "./check.ts";
import { TranspileError } from "./errors.ts";

const KEYWORDS = new Set([
  "False", "None", "True", "and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del", "elif", "else", "except",
  "finally", "for", "from", "global", "if", "import", "in", "is", "lambda", "nonlocal", "not", "or", "pass", "raise", "return", "try",
  "while", "with", "yield", "math", "random",
  // builtins and helpers the emitted code calls
  "abs", "bool", "dict", "float", "int", "len", "list", "max", "min", "pow", "print", "round", "str",
  "js_btoa", "js_div", "js_get", "js_message", "js_mod", "js_number", "js_pow", "js_same", "js_str",
  "json_loads", "js_encode_uri_component", "js_hmac_sha256_hex", "js_hmac_sha256_base64", "js_random_uuid", "sys",
  "js_index_of", "js_len", "js_slice", "js_sort_numbers", "js_sort_strings", "js_trim",
]);

/** getOrder → get_order; keywords and the module names the output imports get a trailing underscore. */
export function pythonName(name: string): string {
  const snake = name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
  return KEYWORDS.has(snake) ? `${snake}_` : snake;
}

/** Names the emitted code needs from the runtime's lang module and the standard library. */
export const PYTHON_HELPERS = [
  "js_btoa", "js_div", "js_encode_uri_component", "js_get", "js_hmac_sha256_base64", "js_hmac_sha256_hex", "js_index_of", "js_len", "js_mod",
  "js_number", "js_pow", "js_random_uuid", "js_same", "js_slice", "js_sort_numbers", "js_sort_strings", "js_str", "js_trim",
] as const;

class PythonEmitter {
  private readonly lines: string[] = [];
  private readonly checked: Checked;
  private readonly configKey: (name: string) => string;
  private readonly logicName: (name: string) => string;

  constructor(checked: Checked, configKey: (name: string) => string, logicName: (name: string) => string) {
    this.checked = checked;
    this.configKey = configKey;
    this.logicName = logicName;
  }

  private type(expr: Expr): Type {
    const type = this.checked.types.get(expr);
    if (type === undefined) throw new Error(`internal: no type for ${expr.kind} at line ${expr.line}`);
    return type;
  }

  private line(depth: number, text: string): void {
    this.lines.push(`${"    ".repeat(depth)}${text}`);
  }

  /** Two TypeScript names that become one Python name would silently share a variable. */
  private checkNames(): void {
    const seen = new Map<string, string>();
    const visit = (name: string, line: number): void => {
      const python = pythonName(name);
      const other = seen.get(python);
      if (other !== undefined && other !== name) throw new TranspileError(this.checked.fn.name, line, `${other} and ${name} are both ${python} in Python; rename one`, "SL-T004");
      seen.set(python, name);
    };
    this.checked.fn.params.forEach((name) => visit(name, 1));
    const walk = (statements: readonly Stmt[]): void =>
      statements.forEach((statement) => {
        if (statement.kind === "let" || statement.kind === "forOf") visit(statement.name, statement.line);
        if (statement.kind === "try") visit(statement.param, statement.line);
        if (statement.kind === "if") {
          walk(statement.then);
          walk(statement.otherwise ?? []);
        }
        if (statement.kind === "for") walk([...(statement.init === undefined ? [] : [statement.init]), ...statement.body]);
        if (statement.kind === "forOf" || statement.kind === "while") walk(statement.body);
        if (statement.kind === "try") {
          walk(statement.body);
          walk(statement.handler);
        }
      });
    walk(this.checked.fn.body);
  }

  run(): string {
    this.checkNames();
    const [req, next, ctx] = this.checked.fn.params.map(pythonName);
    const logic = this.checked.logic;
    const params = logic === undefined ? `${req}, ${next}, ${ctx}` : logic.input.map((field) => pythonName(field.name)).join(", ");
    this.line(0, `def ${pythonName(this.checked.fn.name)}(${params}):`);
    this.block(this.checked.fn.body, 1);
    return `${this.lines.join("\n")}\n`;
  }

  private block(statements: readonly Stmt[], depth: number): void {
    if (statements.length === 0) this.line(depth, "pass");
    statements.forEach((statement) => this.statement(statement, depth));
  }

  private statement(statement: Stmt, depth: number): void {
    switch (statement.kind) {
      case "let":
        return this.line(depth, `${pythonName(statement.name)} = ${this.expr(statement.init)}`);
      case "assign":
        return this.line(depth, `${pythonName(statement.name)} ${statement.op} ${this.expr(statement.value)}`);
      case "if": {
        this.line(depth, `if ${this.expr(statement.test)}:`);
        this.block(statement.then, depth + 1);
        let otherwise = statement.otherwise;
        while (otherwise !== undefined && otherwise.length === 1 && otherwise[0]?.kind === "if") {
          const nested: Extract<Stmt, { kind: "if" }> = otherwise[0];
          this.line(depth, `elif ${this.expr(nested.test)}:`);
          this.block(nested.then, depth + 1);
          otherwise = nested.otherwise;
        }
        if (otherwise !== undefined) {
          this.line(depth, "else:");
          this.block(otherwise, depth + 1);
        }
        return;
      }
      case "for":
        if (statement.init !== undefined) this.statement(statement.init, depth);
        this.line(depth, `while ${this.expr(statement.test)}:`);
        this.block(statement.body, depth + 1);
        if (statement.update !== undefined) this.statement(statement.update, depth + 1);
        return;
      case "forOf":
        this.line(depth, `for ${pythonName(statement.name)} in ${this.expr(statement.iterable)}:`);
        return this.block(statement.body, depth + 1);
      case "while":
        this.line(depth, `while ${this.expr(statement.test)}:`);
        return this.block(statement.body, depth + 1);
      case "break":
        return this.line(depth, "break");
      case "return":
        return this.line(depth, `return ${this.expr(statement.value)}`);
      case "throw":
        return this.line(depth, `raise RuntimeError(${this.expr(statement.message)})`);
      case "try":
        this.line(depth, "try:");
        this.block(statement.body, depth + 1);
        this.line(depth, `except Exception as ${pythonName(statement.param)}:`);
        return this.block(statement.handler, depth + 1);
      case "expression":
        return this.line(depth, this.expr(statement.value));
    }
  }

  /** A value converted like String(value) unless it already is a string. */
  private text(expr: Expr): string {
    const type = this.type(expr);
    return type.base === "string" && !type.nullable ? this.expr(expr) : `js_str(${this.expr(expr)})`;
  }

  private args(expr: Extract<Expr, { kind: "call" }>, builtin: Builtin): string[] {
    const strings = STRING_PARAMS[builtin] ?? [];
    return expr.args.map((arg, index) => (arg.kind === "compare" ? "" : strings.includes(index) && this.type(arg).base === "json" ? this.text(arg) : this.expr(arg)));
  }

  expr(expr: Expr): string {
    switch (expr.kind) {
      case "number":
        return expr.integer ? String(expr.value) : /[.eE]/.test(String(expr.value)) ? String(expr.value) : `${expr.value}.0`;
      case "string":
        return JSON.stringify(expr.value);
      case "template": {
        const parts = expr.parts.map((part) => (typeof part === "string" ? JSON.stringify(part) : this.text(part)));
        return parts.length === 0 ? '""' : `(${parts.join(" + ")})`;
      }
      case "boolean":
        return expr.value ? "True" : "False";
      case "null":
        return "None";
      case "name":
        return pythonName(expr.name);
      case "member":
        return this.member(expr);
      case "call":
        return this.call(expr);
      case "await":
        return this.expr(expr.value);
      case "unary":
        return expr.op === "!" ? `(not ${this.expr(expr.value)})` : `(-${this.expr(expr.value)})`;
      case "binary":
        return this.binary(expr);
      case "logical": {
        const left = this.expr(expr.left);
        const right = this.expr(expr.right);
        if (expr.op === "??") return `(${right} if ${left} is None else ${left})`;
        return `(${left} ${expr.op === "&&" ? "and" : "or"} ${right})`;
      }
      case "conditional":
        return `(${this.expr(expr.then)} if ${this.expr(expr.test)} else ${this.expr(expr.otherwise)})`;
      case "object":
        return `{${expr.entries.map((entry) => `${JSON.stringify(entry.key)}: ${this.expr(entry.value)}`).join(", ")}}`;
      case "array":
        return `[${expr.items.map((item) => this.expr(item)).join(", ")}]`;
      case "compare":
        throw new Error(`internal: a comparison is only read by toSorted (line ${expr.line})`);
    }
  }

  private binary(expr: Extract<Expr, { kind: "binary" }>): string {
    const left = this.expr(expr.left);
    const right = this.expr(expr.right);
    if (expr.op === "===" || expr.op === "!==") {
      const negate = expr.op === "!==";
      if (expr.right.kind === "null") return `(${left} is ${negate ? "not " : ""}None)`;
      if (expr.left.kind === "null") return `(${right} is ${negate ? "not " : ""}None)`;
      const loose = this.type(expr.left).base === "json" || this.type(expr.right).base === "json";
      if (loose) return `(${negate ? "not " : ""}js_same(${left}, ${right}))`;
      return `(${left} ${negate ? "!=" : "=="} ${right})`;
    }
    if (expr.op === "+" && (this.type(expr.left).base === "string" || this.type(expr.right).base === "string")) return `(${this.text(expr.left)} + ${this.text(expr.right)})`;
    if (expr.op === "%") return `js_mod(${left}, ${right})`;
    if (expr.op === "/") return `js_div(${left}, ${right})`;
    if (expr.op === "**") return `js_pow(${left}, ${right})`;
    return `(${left} ${expr.op} ${right})`;
  }

  private member(expr: Extract<Expr, { kind: "member" }>): string {
    const builtin = this.checked.builtins.get(expr);
    const object = (): string => this.expr(expr.object);
    switch (builtin) {
      case "input":
        return pythonName(this.checked.configFields.get(expr)?.name ?? expr.name);
      case "ctx.config": {
        const field = this.checked.configFields.get(expr);
        return `${pythonName(this.checked.fn.params[2])}.config[${JSON.stringify(this.configKey(field?.name ?? expr.name))}]`;
      }
      case "ctx.operation.name":
      case "ctx.operation.method":
      case "ctx.operation.path":
        return `${pythonName(this.checked.fn.params[2])}.operation.${expr.name}`;
      case "ctx.sdk.name":
      case "ctx.sdk.version":
      case "ctx.sdk.language":
        return `${pythonName(this.checked.fn.params[2])}.sdk.${expr.name}`;
      case "json.get":
        return `js_get(${object()}, ${JSON.stringify(expr.name)})`;
      case "string.length":
        return `js_len(${object()})`;
      case "list.length":
        return `len(${object()})`;
      case "error.message":
        return `js_message(${object()})`;
      default:
        return `${object()}.${expr.name}`;
    }
  }

  private call(expr: Extract<Expr, { kind: "call" }>): string {
    const builtin = this.checked.builtins.get(expr);
    if (builtin === undefined) throw new Error(`internal: unresolved call at line ${expr.line}`);
    if (builtin === "logic") return `${this.logicName(this.checked.logicCalls.get(expr)?.name ?? "")}(${logicArgs(this.checked, expr).map(({ value }) => this.expr(value)).join(", ")})`;
    const args = this.args(expr, builtin);
    const ctx = pythonName(this.checked.fn.params[2]);
    const callee = expr.callee;
    const target = (): string => (callee.kind === "member" ? this.expr(callee.object) : "");
    switch (builtin) {
      case "next":
        return `${pythonName(this.checked.fn.params[1])}(${args.join(", ")})`;
      case "req.header":
      case "res.header":
      case "res.text":
      case "res.json":
        return `${target()}.${expr.callee.kind === "member" ? expr.callee.name : ""}(${args.join(", ")})`;
      case "req.withHeader":
        return `${target()}.with_header(${args.join(", ")})`;
      case "req.withoutHeader":
        return `${target()}.without_header(${args.join(", ")})`;
      case "req.withUrl":
        return `${target()}.with_url(${args.join(", ")})`;
      case "req.withBody":
        return `${target()}.with_body((${args[0] ?? '""'}).encode("utf-8"))`;
      case "req.text":
        return `${target()}.text()`;
      case "ctx.clock.now":
        return `${ctx}.clock.now()`;
      case "ctx.clock.sleep":
        return `${ctx}.clock.sleep(${args.join(", ")})`;
      case "ctx.state.get":
        return `${ctx}.state.get(${args.join(", ")})`;
      case "ctx.state.set": {
        const options = expr.args[2];
        const ttl = options?.kind === "object" ? options.entries[0]?.value : undefined;
        return `${ctx}.state.set(${args.slice(0, 2).join(", ")}${ttl === undefined ? "" : `, ttl_ms=${this.expr(ttl)}`})`;
      }
      case "ctx.state.setIfAbsent": {
        const options = expr.args[2];
        const ttl = options?.kind === "object" ? options.entries[0]?.value : undefined;
        return `${ctx}.state.set_if_absent(${args.slice(0, 2).join(", ")}${ttl === undefined ? "" : `, ttl_ms=${this.expr(ttl)}`})`;
      }
      case "ctx.state.delete":
        return `${ctx}.state.delete(${args.join(", ")})`;
      case "ctx.state.deleteIf":
        return `${ctx}.state.delete_if(${args.join(", ")})`;
      case "ctx.emit":
        return `${ctx}.emit(${args.join(", ")})`;
      case "ctx.request":
        return `${ctx}.request(${args.join(", ")})`;
      case "ctx.send":
        return `${ctx}.send(${args.join(", ")})`;
      case "Math.min":
      case "Math.max":
        return `${builtin === "Math.min" ? "min" : "max"}(${args.join(", ")})`;
      case "Math.floor":
        // int(): math.floor returns a float on Python 2.7.
        return `int(math.floor(${args.join(", ")}))`;
      case "Math.ceil":
        return `int(math.ceil(${args.join(", ")}))`;
      case "Math.abs":
        return `abs(${args.join(", ")})`;
      case "Math.random":
        return "random.random()";
      case "String":
        return `js_str(${args.join(", ")})`;
      case "Number":
        return `js_number(${args.join(", ")})`;
      case "btoa":
        return `js_btoa(${args.join(", ")})`;
      case "encodeURIComponent":
        return `js_encode_uri_component(${args.join(", ")})`;
      case "JSON.parse":
        return `json_loads(${args.join(", ")})`;
      case "string.split":
        return `${target()}.split(${args[0] ?? ""})`;
      case "string.startsWith":
        return `${target()}.startswith(${args[0] ?? ""})`;
      case "string.endsWith":
        return `${target()}.endswith(${args[0] ?? ""})`;
      case "string.includes":
        return `(${args[0] ?? ""} in ${target()})`;
      case "string.indexOf":
        return `js_index_of(${target()}, ${args[0] ?? ""})`;
      case "string.slice":
        return `js_slice(${[target(), ...args].join(", ")})`;
      case "string.toLowerCase":
        return `${target()}.lower()`;
      case "string.toUpperCase":
        return `${target()}.upper()`;
      case "string.trim":
        return `js_trim(${target()})`;
      case "string.replace":
        return `${target()}.replace(${args[0] ?? ""}, ${args[1] ?? ""}, 1)`;
      case "string.replaceAll":
        return `${target()}.replace(${args[0] ?? ""}, ${args[1] ?? ""})`;
      case "list.join":
        return `${args[0] ?? ""}.join(${target()})`;
      case "list.toSorted": {
        const direction = expr.args[0]?.kind === "compare" ? expr.args[0].direction : undefined;
        return direction === undefined ? `js_sort_strings(${target()})` : `js_sort_numbers(${target()}, ${direction === "desc" ? "True" : "False"})`;
      }
      case "randomUUID":
        return "js_random_uuid()";
      case "hmacSha256Hex":
        return `js_hmac_sha256_hex(${args.join(", ")})`;
      case "hmacSha256Base64":
        return `js_hmac_sha256_base64(${args.join(", ")})`;
      default:
        throw new Error(`internal: ${builtin} is not a call`);
    }
  }
}

/** The Python source of one middleware: `def name(req, next, ctx): …`. configKey maps a config field to its key in ctx.config. */
export function emitPython(checked: Checked, configKey: (name: string) => string, logicName: (name: string) => string = pythonName): string {
  return new PythonEmitter(checked, configKey, logicName).run();
}
