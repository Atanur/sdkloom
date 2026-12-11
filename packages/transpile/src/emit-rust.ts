// Checked subset AST → a Rust function. Integers are i64, other numbers f64; values that may be absent, and JSON, are
// Json. Errors travel with `?`; a try is an immediately-called closure returning Result<Option<Response>, Error>, so a
// return inside it leaves the middleware and an error reaches the catch. Values are cloned where they are read, so
// ownership never differs from the TypeScript source.

import type { Expr, Stmt } from "./ast.ts";
import { inputType, logicArgs, STRING_PARAMS, type Builtin, type Checked, type Type } from "./check.ts";
import { TranspileError } from "./errors.ts";

const KEYWORDS = new Set([
  "as", "async", "await", "break", "const", "continue", "crate", "dyn", "else", "enum", "extern", "false", "fn", "for", "if", "impl", "in",
  "let", "loop", "match", "mod", "move", "mut", "pub", "ref", "return", "self", "Self", "static", "struct", "super", "trait", "true", "type",
  "unsafe", "use", "where", "while", "abstract", "become", "box", "do", "final", "macro", "override", "priv", "typeof", "unsized", "virtual",
  "yield", "try",
  // names the emitted code uses
  "attempt", "caught", "value", "Json", "Error", "Request", "Response", "Context", "Next",
]);

export function rustName(name: string): string {
  return KEYWORDS.has(name) ? `${name}_` : name;
}

/** The Rust type of a checked type: anything that may be absent, and JSON, is Json. */
export function rustType(type: Type): string {
  if (type.nullable) return "Json";
  switch (type.base) {
    case "int":
      return "i64";
    case "float":
      return "f64";
    case "boolean":
      return "bool";
    case "string":
      return "String";
    case "request":
      return "Request";
    case "response":
      return "Response";
    case "list":
      return "Vec<Json>";
    case "error":
      return "Error";
    default:
      return "Json";
  }
}

const COPY = new Set(["i64", "f64", "bool"]);

/** kit helper turning a Json into the concrete type, failing like a JavaScript TypeError. */
const FROM_JSON: Readonly<Partial<Record<Type["base"], string>>> = {
  int: "to_i64",
  float: "to_f64",
  string: "to_string",
  boolean: "to_bool",
  list: "to_list",
  map: "to_object",
};

/** A Rust string literal: printable ASCII as is, \\ \" \n \r \t, everything else as \u{…} (Rust has no \b or \f). */
export function rustString(text: string): string {
  let out = '"';
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (char === '"') out += '\\"';
    else if (char === "\\") out += "\\\\";
    else if (char === "\n") out += "\\n";
    else if (char === "\r") out += "\\r";
    else if (char === "\t") out += "\\t";
    else if (code >= 0x20 && code < 0x7f) out += char;
    // A lone surrogate cannot be in a Rust string; it becomes U+FFFD, as UTF-8 decoding would make it.
    else out += `\\u{${(code >= 0xd800 && code < 0xe000 ? 0xfffd : code).toString(16)}}`;
  }
  return `${out}"`;
}

const literal = rustString;

class RustEmitter {
  private readonly lines: string[] = [];
  private readonly checked: Checked;
  private readonly param: (index: 0 | 1 | 2) => string;
  private tries = 0;
  private loopsOutsideTry = 0;

  private readonly logicName: (name: string) => string;

  constructor(checked: Checked, logicName: (name: string) => string) {
    this.checked = checked;
    this.logicName = logicName;
    this.param = (index) => rustName(checked.fn.params[index]);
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
    this.line(0, "#[allow(unused_mut, unused_variables, unused_assignments, unreachable_code, unused_parens, clippy::all)]");
    const logic = this.checked.logic;
    if (logic === undefined) {
      this.line(0, `pub fn ${rustName(fn.name)}(${this.param(0)}: Request, ${this.param(1)}: Next, ${this.param(2)}: &Context) -> Result<Response, Error> {`);
    } else {
      // Strings come in as &str, the idiomatic parameter type; each read makes the String the body works with.
      const params = logic.input.map((field) => {
        const type = rustType(inputType(field));
        return `${rustName(field.name)}: ${type === "String" ? "&str" : type}`;
      });
      this.line(0, `pub fn ${rustName(fn.name)}(${params.join(", ")}) -> Result<${rustType(logic.returns)}, Error> {`);
    }
    this.block(fn.body, 1);
    const last = fn.body.at(-1);
    if (last?.kind !== "return" && last?.kind !== "throw") this.line(1, 'Err(Error::thrown("sdkloom: the function ended without a return"))');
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

  private returnValue(value: string): string {
    return this.tries > 0 ? `return Ok(Some(${value}));` : `return Ok(${value});`;
  }

  private assign(statement: Extract<Stmt, { kind: "assign" }>): string {
    const target = this.variableType(statement.name, statement.line);
    const name = rustName(statement.name);
    if (statement.op === "=") return `${name} = ${this.coerce(statement.value, target)};`;
    if (target.base === "string") return `${name} = format!("{}{}", ${name}, ${this.text(statement.value)});`;
    return `${name} ${statement.op} ${this.coerce(statement.value, target)};`;
  }

  private statement(statement: Stmt, depth: number): void {
    switch (statement.kind) {
      case "let": {
        const type = this.checked.declarations.get(statement);
        if (type === undefined) throw new Error("internal: undeclared variable");
        return this.line(depth, `let mut ${rustName(statement.name)}: ${rustType(type)} = ${this.coerce(statement.init, type)};`);
      }
      case "assign":
        return this.line(depth, this.assign(statement));
      case "expression":
        return this.line(depth, this.isUnit(statement.value) ? `${this.expr(statement.value)};` : `let _ = ${this.expr(statement.value)};`);
      case "if":
        return this.ifStatement(statement, depth);
      case "for":
        this.line(depth, "{");
        if (statement.init !== undefined) this.statement(statement.init, depth + 1);
        this.line(depth + 1, `while ${this.expr(statement.test)} {`);
        this.loop(statement.body, depth + 2);
        if (statement.update !== undefined) this.statement(statement.update, depth + 2);
        this.line(depth + 1, "}");
        return this.line(depth, "}");
      case "forOf":
        // An array the checker knows (a literal, split, toSorted) is already a Vec; JSON is read as one.
        this.line(depth, `for ${rustName(statement.name)} in ${rustType(this.type(statement.iterable)) === "Vec<Json>" ? this.expr(statement.iterable) : `to_list(&${this.expr(statement.iterable)})?`} {`);
        if (this.checked.declarations.get(statement)?.base === "string") this.line(depth + 1, `let ${rustName(statement.name)}: String = to_string(&${rustName(statement.name)})?;`);
        this.loop(statement.body, depth + 1);
        return this.line(depth, "}");
      case "while":
        this.line(depth, `while ${this.expr(statement.test)} {`);
        this.loop(statement.body, depth + 1);
        return this.line(depth, "}");
      case "break":
        if (this.loopsOutsideTry === 0) throw new TranspileError(this.checked.fn.name, statement.line, "Rust cannot break out of a loop from inside try; move the loop into the try", "SL-T002");
        return this.line(depth, "break;");
      case "return":
        return this.line(depth, this.returnValue(this.coerce(statement.value, this.checked.logic?.returns ?? { base: "response", nullable: false })));
      case "throw":
        return this.line(depth, `return Err(Error::thrown(${this.text(statement.message)}));`);
      case "try":
        return this.tryStatement(statement, depth);
    }
  }

  private loop(body: readonly Stmt[], depth: number): void {
    this.loopsOutsideTry += 1;
    this.block(body, depth);
    this.loopsOutsideTry -= 1;
  }

  private isUnit(expr: Expr): boolean {
    const inner = expr.kind === "await" ? expr.value : expr;
    if (inner.kind !== "call") return false;
    return ["ctx.clock.sleep", "ctx.state.set", "ctx.state.delete", "ctx.state.deleteIf", "ctx.emit"].includes(this.checked.builtins.get(inner) ?? "");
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

  private tryStatement(statement: Extract<Stmt, { kind: "try" }>, depth: number): void {
    const saved = this.loopsOutsideTry;
    this.loopsOutsideTry = 0;
    const outer = this.tries;
    this.tries = outer + 1;
    const result = this.checked.logic === undefined ? "Response" : rustType(this.checked.logic.returns);
    this.line(depth, `let attempt: Result<Option<${result}>, Error> = (|| -> Result<Option<${result}>, Error> {`);
    this.block(statement.body, depth + 1);
    this.line(depth + 1, "Ok(None)");
    this.line(depth, "})();");
    this.tries = outer;
    this.loopsOutsideTry = saved;
    this.line(depth, "match attempt {");
    this.line(depth + 1, `Ok(Some(value)) => {`);
    this.line(depth + 2, this.returnValue("value"));
    this.line(depth + 1, "}");
    this.line(depth + 1, "Ok(None) => {}");
    this.line(depth + 1, "Err(caught) => {");
    this.line(depth + 2, `let ${rustName(statement.param)}: Error = caught;`);
    this.block(statement.handler, depth + 2);
    this.line(depth + 1, "}");
    this.line(depth, "}");
  }

  /** An expression for a slot of the given type. */
  private coerce(expr: Expr, target: Type): string {
    const actual = this.type(expr);
    if (expr.kind === "null") return "Json::Null";
    const from = rustType(actual);
    const to = rustType(target);
    const value = this.expr(expr);
    if (from === to) return value;
    if (to === "Json") return `Json::from(${value})`;
    if (from === "Json") return `${FROM_JSON[target.base] ?? "Ok::<Json, Error>"}(&${value})?`;
    if (from === "i64" && to === "f64") return `(${value} as f64)`;
    return value;
  }

  private float(expr: Expr): string {
    return this.coerce(expr, { base: "float", nullable: false });
  }

  private text(expr: Expr): string {
    const type = this.type(expr);
    return type.base === "string" && !type.nullable ? this.expr(expr) : `js_str(&Json::from(${this.expr(expr)}))`;
  }

  private args(expr: Extract<Expr, { kind: "call" }>, builtin: Builtin): string[] {
    const strings = STRING_PARAMS[builtin] ?? [];
    return expr.args.map((arg, index) => (arg.kind === "compare" ? "" : strings.includes(index) ? this.text(arg) : this.expr(arg)));
  }

  expr(expr: Expr): string {
    switch (expr.kind) {
      case "number":
        if (expr.integer) return `${expr.value}_i64`;
        return /[.eE]/.test(String(expr.value)) ? `${expr.value}_f64` : `${expr.value}.0_f64`;
      case "string":
        return `String::from(${literal(expr.value)})`;
      case "template": {
        const parts = expr.parts.map((part) => (typeof part === "string" ? this.expr({ kind: "string", line: expr.line, value: part }) : this.text(part)));
        return parts.length === 0 ? "String::new()" : `format!("${"{}".repeat(parts.length)}", ${parts.join(", ")})`;
      }
      case "boolean":
        return String(expr.value);
      case "null":
        return "Json::Null";
      case "name": {
        const type = rustType(this.type(expr));
        return COPY.has(type) ? rustName(expr.name) : `${rustName(expr.name)}.clone()`;
      }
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
        const left = this.type(expr.left);
        if (rustType(left) !== "Json") return this.coerce(expr.left, type);
        const read = rustType(type) === "Json" ? "value" : `${FROM_JSON[type.base] ?? "Ok::<Json, Error>"}(&value)?`;
        return `{ let value: Json = ${this.expr(expr.left)}; if value.is_null() { ${this.coerce(expr.right, type)} } else { ${read} } }`;
      }
      case "conditional": {
        const type = this.type(expr);
        return `(if ${this.expr(expr.test)} { ${this.coerce(expr.then, type)} } else { ${this.coerce(expr.otherwise, type)} })`;
      }
      case "object":
        return `Json::object(vec![${expr.entries.map((entry) => `(${literal(entry.key)}, Json::from(${this.expr(entry.value)}))`).join(", ")}])`;
      case "array":
        return `vec![${expr.items.map((item) => `Json::from(${this.expr(item)})`).join(", ")}]`;
      case "compare":
        throw new Error(`internal: a comparison is only read by toSorted (line ${expr.line})`);
    }
  }

  private binary(expr: Extract<Expr, { kind: "binary" }>): string {
    const left = this.type(expr.left);
    const right = this.type(expr.right);
    const floats = left.base === "float" || right.base === "float";
    const number = (side: Expr): string => (floats ? this.float(side) : this.expr(side));
    switch (expr.op) {
      case "===":
      case "!==":
        return this.equality(expr, left, right);
      case "+":
        if (left.base === "string" || right.base === "string") return `format!("{}{}", ${this.text(expr.left)}, ${this.text(expr.right)})`;
        return `(${number(expr.left)} + ${number(expr.right)})`;
      case "/":
        return `js_div(${this.float(expr.left)}, ${this.float(expr.right)})`;
      case "**":
        return `js_pow(${this.float(expr.left)}, ${this.float(expr.right)})`;
      case "%":
        return floats ? `(${this.float(expr.left)} % ${this.float(expr.right)})` : `js_rem(${this.expr(expr.left)}, ${this.expr(expr.right)})?`;
      default:
        if (left.base === "string" && right.base === "string") return `(${this.expr(expr.left)} ${expr.op} ${this.expr(expr.right)})`;
        return `(${number(expr.left)} ${expr.op} ${number(expr.right)})`;
    }
  }

  private equality(expr: Extract<Expr, { kind: "binary" }>, left: Type, right: Type): string {
    const equal = expr.op === "===";
    const other = expr.right.kind === "null" ? { type: left, side: expr.left } : expr.left.kind === "null" ? { type: right, side: expr.right } : undefined;
    if (other !== undefined) {
      // A value Rust knows is present is never null.
      if (rustType(other.type) !== "Json") return equal ? "false" : "true";
      return `(${equal ? "" : "!"}${this.expr(other.side)}.is_null())`;
    }
    const numeric = (type: Type): boolean => !type.nullable && (type.base === "int" || type.base === "float");
    const plain = (type: Type): boolean => numeric(type) || (!type.nullable && (type.base === "boolean" || type.base === "string"));
    if (plain(left) && plain(right) && (left.base === right.base || (numeric(left) && numeric(right)))) {
      const floats = left.base === "float" || right.base === "float";
      const side = (code: Expr): string => (floats ? this.float(code) : this.expr(code));
      return `(${side(expr.left)} ${equal ? "==" : "!="} ${side(expr.right)})`;
    }
    return `(${equal ? "" : "!"}js_same(&Json::from(${this.expr(expr.left)}), &Json::from(${this.expr(expr.right)})))`;
  }

  /** The object of a member read or a &self method call: a variable is borrowed, not cloned (a request clone copies its body). */
  private borrowed(expr: Expr): string {
    return expr.kind === "name" ? rustName(expr.name) : this.expr(expr);
  }

  private member(expr: Extract<Expr, { kind: "member" }>): string {
    const builtin = this.checked.builtins.get(expr);
    const ctx = this.param(2);
    switch (builtin) {
      case "input": {
        const name = rustName(this.checked.configFields.get(expr)?.name ?? expr.name);
        return this.type(expr).base === "string" ? `${name}.to_string()` : name;
      }
      case "ctx.config": {
        const field = this.checked.configFields.get(expr);
        const read = `${ctx}.config(${literal(field?.name ?? expr.name)})`;
        const type = this.type(expr);
        return rustType(type) === "Json" ? read : `${FROM_JSON[type.base] ?? "Ok::<Json, Error>"}(&${read})?`;
      }
      case "ctx.operation.name":
      case "ctx.operation.method":
      case "ctx.operation.path":
        return `${ctx}.operation.${expr.name}.clone()`;
      case "ctx.sdk.name":
      case "ctx.sdk.version":
      case "ctx.sdk.language":
        return `${ctx}.sdk.${expr.name}.clone()`;
      case "req.method":
        return `${this.borrowed(expr.object)}.method.clone()`;
      case "req.url":
        return `${this.borrowed(expr.object)}.url.clone()`;
      case "res.status":
        return `i64::from(${this.borrowed(expr.object)}.status)`;
      case "json.get":
        return `js_get(&${this.borrowed(expr.object)}, ${literal(expr.name)})?`;
      case "string.length":
        return `js_length(&${this.borrowed(expr.object)})`;
      case "list.length":
        return `(${this.borrowed(expr.object)}.len() as i64)`;
      case "error.message":
        return `js_message(&${this.expr(expr.object)})`;
      default:
        throw new Error(`internal: unresolved member ${expr.name} at line ${expr.line}`);
    }
  }

  private call(expr: Extract<Expr, { kind: "call" }>): string {
    const builtin = this.checked.builtins.get(expr);
    if (builtin === undefined) throw new Error(`internal: unresolved call at line ${expr.line}`);
    if (builtin === "logic") return `${this.logicName(this.checked.logicCalls.get(expr)?.name ?? "")}(${logicArgs(this.checked, expr).map(({ value, type }) => (type.base === "string" ? `&${this.coerce(value, type)}` : this.coerce(value, type))).join(", ")})?`;
    const args = this.args(expr, builtin);
    const ctx = this.param(2);
    const callee = expr.callee;
    const target = (): string => (callee.kind === "member" ? this.borrowed(callee.object) : "");
    // Milliseconds and TTLs are whole numbers in every target; a fraction is dropped (Java does the same).
    const int = (arg: Expr | undefined): string => {
      if (arg === undefined) return "0";
      const type = this.type(arg);
      return type.base === "float" && !type.nullable ? `(${this.expr(arg)} as i64)` : this.coerce(arg, { base: "int", nullable: false });
    };
    const request = (arg: Expr | undefined): string => (arg === undefined ? "" : this.coerce(arg, { base: "request", nullable: false }));
    switch (builtin) {
      case "next":
        return `${this.param(1)}(${request(expr.args[0])})?`;
      case "req.header":
      case "res.header":
        return `Json::from(${target()}.header(&${args[0] ?? ""}))`;
      case "req.withHeader":
        return `${target()}.with_header(&${args[0] ?? ""}, &${args[1] ?? ""})`;
      case "req.withoutHeader":
        return `${target()}.without_header(&${args[0] ?? ""})`;
      case "req.withUrl":
        return `${target()}.with_url(&${args[0] ?? ""})`;
      case "req.withBody":
        return `${target()}.with_body(Some(${args[0] ?? "String::new()"}.into_bytes()))`;
      case "req.text":
        return `${target()}.text()`;
      case "res.text":
        return `${target()}.text()`;
      case "res.json":
        return `${target()}.json()?`;
      case "ctx.clock.now":
        return `${ctx}.clock.now()`;
      case "ctx.clock.sleep":
        return `${ctx}.clock.sleep(${int(expr.args[0])})`;
      case "ctx.state.get":
        return `${ctx}.state.get(&${args[0] ?? ""})`;
      case "ctx.state.set": {
        const options = expr.args[2];
        const ttl = options?.kind === "object" ? options.entries[0]?.value : undefined;
        return `${ctx}.state.set(&${args[0] ?? ""}, Json::from(${args[1] ?? "Json::Null"}), ${ttl === undefined ? "None" : `Some(${int(ttl)})`})`;
      }
      case "ctx.state.setIfAbsent": {
        const options = expr.args[2];
        const ttl = options?.kind === "object" ? options.entries[0]?.value : undefined;
        return `${ctx}.state.set_if_absent(&${args[0] ?? ""}, Json::from(${args[1] ?? "Json::Null"}), ${ttl === undefined ? "None" : `Some(${int(ttl)})`})`;
      }
      case "ctx.state.deleteIf":
        return `${ctx}.state.delete_if(&${args[0] ?? ""}, &${args[1] ?? ""})`;
      case "ctx.state.delete":
        return `${ctx}.state.delete(&${args[0] ?? ""})`;
      case "ctx.emit": {
        const fields = expr.args[1];
        const value = fields === undefined ? "Json::Object(vec![])" : this.type(fields).base === "json" ? `to_object(&${args[1] ?? ""})?` : (args[1] ?? "");
        return `${ctx}.emit(&${args[0] ?? ""}, ${value})`;
      }
      case "ctx.request":
        return `${ctx}.request(&${args[0] ?? ""}, &${args[1] ?? ""})`;
      case "ctx.send":
        return `${ctx}.send(${request(expr.args[0])})?`;
      case "Math.min":
      case "Math.max": {
        const name = builtin === "Math.min" ? "min" : "max";
        const floats = this.type(expr).base === "float";
        const items = expr.args.map((arg) => (floats ? this.float(arg) : this.coerce(arg, { base: "int", nullable: false })));
        return items.slice(1).reduce((acc, item) => `${acc}.${name}(${item})`, items[0] ?? "0");
      }
      case "Math.floor":
        return `(${this.float(expr.args[0] ?? expr)}.floor() as i64)`;
      case "Math.ceil":
        return `(${this.float(expr.args[0] ?? expr)}.ceil() as i64)`;
      case "Math.abs":
        return this.type(expr).base === "int" ? `${this.coerce(expr.args[0] ?? expr, { base: "int", nullable: false })}.abs()` : `${this.float(expr.args[0] ?? expr)}.abs()`;
      case "Math.random":
        return "js_random()";
      case "String":
        return `js_str(&Json::from(${this.expr(expr.args[0] ?? expr)}))`;
      case "Number":
        return `js_number(&${args[0] ?? ""})`;
      case "btoa":
        return `js_btoa(&${args[0] ?? ""})?`;
      case "encodeURIComponent":
        return `js_encode_uri_component(&${args[0] ?? ""})`;
      case "JSON.parse":
        return `Json::parse(&${args.join(", ")}).map_err(Error::thrown)?`;
      case "string.split":
        return `js_split(&${target()}, &${args[0] ?? ""})`;
      case "string.startsWith":
        return `js_starts_with(&${target()}, &${args[0] ?? ""})`;
      case "string.endsWith":
        return `js_ends_with(&${target()}, &${args[0] ?? ""})`;
      case "string.includes":
        return `js_includes(&${target()}, &${args[0] ?? ""})`;
      case "string.indexOf":
        return `js_index_of(&${target()}, &${args[0] ?? ""})`;
      case "string.slice":
        return `js_slice(&${target()}, ${args[0] ?? ""}, ${args[1] === undefined ? "None" : `Some(${args[1]})`})`;
      case "string.toLowerCase":
        return `js_lower(&${target()})`;
      case "string.toUpperCase":
        return `js_upper(&${target()})`;
      case "string.trim":
        return `js_trim(&${target()})`;
      case "string.replace":
        return `js_replace_first(&${target()}, &${args[0] ?? ""}, &${args[1] ?? ""})`;
      case "string.replaceAll":
        return `js_replace_all(&${target()}, &${args[0] ?? ""}, &${args[1] ?? ""})`;
      case "list.join":
        return `js_join(&${target()}, &${args[0] ?? ""})?`;
      case "list.toSorted": {
        const direction = expr.args[0]?.kind === "compare" ? expr.args[0].direction : undefined;
        return direction === undefined ? `js_sort_strings(&${target()})?` : `js_sort_numbers(&${target()}, ${direction === "desc"})?`;
      }
      case "randomUUID":
        return "js_random_uuid()";
      case "hmacSha256Hex":
        return `js_hmac_sha256_hex(&${args[0] ?? ""}, &${args[1] ?? ""})`;
      case "hmacSha256Base64":
        return `js_hmac_sha256_base64(&${args[0] ?? ""}, &${args[1] ?? ""})`;
      default:
        throw new Error(`internal: ${builtin} is not a call`);
    }
  }
}

/** The Rust source of one middleware: `pub fn name(req: Request, next: Next, ctx: &Context) -> Result<Response, Error>`. */
export function emitRust(checked: Checked, logicName: (name: string) => string = (name) => name): string {
  return new RustEmitter(checked, logicName).run();
}
