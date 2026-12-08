// A recursive-descent parser for the restricted TypeScript subset. Anything outside the subset fails with its rule.

import type { AssignOp, BinaryOp, Expr, MiddlewareFunction, Stmt } from "./ast.ts";
import { TranspileError } from "./errors.ts";
import { decodeTemplateText, tokenize, type Token } from "./lexer.ts";

const UNSUPPORTED_STATEMENTS: Readonly<Record<string, string>> = {
  var: "`var` is not supported; use `const` or `let`",
  switch: "`switch` is not supported; use if/else",
  do: "`do … while` is not supported; use `while`",
  continue: "`continue` is not supported",
  class: "classes are not supported",
  function: "nested functions are not supported",
  async: "nested functions are not supported",
  with: "`with` is not supported",
  delete: "`delete` is not supported",
  import: "imports are not supported inside a middleware",
  export: "exports are not supported inside a middleware",
};

const UNSUPPORTED_OPERATORS: Readonly<Record<string, string>> = {
  typeof: "`typeof` is not supported",
  instanceof: "`instanceof` is not supported",
  in: "`in` is not supported",
  void: "`void` is not supported",
  delete: "`delete` is not supported",
  "?.": "optional chaining is not supported; compare with `undefined` first",
  "...": "spread is not supported",
};

class Parser {
  private index = 0;
  private readonly middleware: string;
  private readonly tokens: readonly Token[];

  constructor(middleware: string, tokens: readonly Token[]) {
    this.middleware = middleware;
    this.tokens = tokens;
  }

  private get current(): Token {
    return this.tokens[this.index] ?? this.tokens[this.tokens.length - 1] ?? { kind: "end", text: "end of source", value: "", line: 1 };
  }

  private peek(offset: number): Token {
    return this.tokens[Math.min(this.index + offset, this.tokens.length - 1)] ?? this.current;
  }

  fail(message: string, rule?: string, line = this.current.line): never {
    const column = line === this.current.line ? this.current.column : undefined;
    throw new TranspileError(this.middleware, line, message, rule, column === undefined ? undefined : { column });
  }

  private is(text: string): boolean {
    const token = this.current;
    return (token.kind === "punct" || token.kind === "name") && token.text === text;
  }

  private eat(text: string): boolean {
    if (!this.is(text)) return false;
    this.index += 1;
    return true;
  }

  private expect(text: string): Token {
    const token = this.current;
    if (!this.eat(text)) this.fail(`expected ${text} but found ${token.text}`);
    return token;
  }

  private name(): string {
    const token = this.current;
    if (token.kind !== "name") this.fail(`expected a name but found ${token.text}`);
    this.index += 1;
    return token.text;
  }

  private semicolon(): void {
    this.eat(";");
  }

  atEnd(): boolean {
    return this.current.kind === "end";
  }

  // ---- function

  parseFunction(): MiddlewareFunction {
    const line = this.current.line;
    this.eat("async");
    let params: string[];
    if (this.eat("function")) {
      if (this.current.kind === "name") this.index += 1;
      params = this.params();
    } else if (this.is("(")) {
      params = this.params();
      this.expect("=>");
    } else {
      this.fail("a middleware takes exactly three parameters (req, next, ctx)", "SL-T001", line);
    }
    if (params.length !== 3) this.fail("a middleware takes exactly three parameters (req, next, ctx)", "SL-T001", line);
    const body = this.is("{") ? this.block() : [{ kind: "return" as const, line: this.current.line, value: this.expression() }];
    this.semicolon();
    if (!this.atEnd()) this.fail(`unexpected ${this.current.text} after the middleware`);
    return { name: this.middleware, params: [params[0] ?? "", params[1] ?? "", params[2] ?? ""], body };
  }

  /** A logic function: `(input) => …`, `input => …` or `function name(input) { … }`, not async. */
  parseLogic(): MiddlewareFunction {
    const line = this.current.line;
    const wrong = "a logic function takes exactly one parameter (input) and is not async";
    if (this.is("async")) this.fail(wrong, "SL-L001", line);
    let params: string[];
    if (this.eat("function")) {
      if (this.current.kind === "name") this.index += 1;
      params = this.params();
    } else if (this.is("(")) {
      params = this.params();
      this.expect("=>");
    } else if (this.current.kind === "name") {
      params = [this.name()];
      this.expect("=>");
    } else {
      this.fail(wrong, "SL-L001", line);
    }
    if (params.length !== 1) this.fail(wrong, "SL-L001", line);
    const body = this.is("{") ? this.block() : [{ kind: "return" as const, line: this.current.line, value: this.expression() }];
    this.semicolon();
    if (!this.atEnd()) this.fail(`unexpected ${this.current.text} after the logic function`);
    return { name: this.middleware, params: [params[0] ?? "", "", ""], body, logic: true };
  }

  private params(): string[] {
    this.expect("(");
    const params: string[] = [];
    while (!this.eat(")")) {
      if (this.is("{") || this.is("[")) this.fail("destructuring is not supported", "SL-T002");
      if (this.is("...")) this.fail("rest parameters are not supported", "SL-T001");
      params.push(this.name());
      if (this.is("=")) this.fail("default parameter values are not supported", "SL-T001");
      if (!this.is(")")) this.expect(",");
    }
    return params;
  }

  // ---- statements

  private block(): Stmt[] {
    this.expect("{");
    const statements: Stmt[] = [];
    while (!this.eat("}")) {
      if (this.atEnd()) this.fail("missing }");
      statements.push(this.statement());
    }
    return statements;
  }

  private body(): Stmt[] {
    return this.is("{") ? this.block() : [this.statement()];
  }

  private statement(): Stmt {
    const token = this.current;
    const line = token.line;
    if (token.kind === "name") {
      const unsupported = UNSUPPORTED_STATEMENTS[token.text];
      if (unsupported !== undefined) this.fail(unsupported, "SL-T002");
      if (this.peek(1).text === ":" && this.peek(1).kind === "punct") this.fail("labels are not supported", "SL-T002");
      switch (token.text) {
        case "const":
        case "let":
          return this.declaration();
        case "if":
          return this.ifStatement();
        case "for":
          return this.forStatement();
        case "while": {
          this.index += 1;
          const test = this.parenthesized();
          return { kind: "while", line, test, body: this.body() };
        }
        case "break":
          this.index += 1;
          this.semicolon();
          return { kind: "break", line };
        case "return": {
          this.index += 1;
          if (this.is(";") || this.is("}")) this.fail("a middleware returns a response", "SL-T003");
          const value = this.expression();
          this.semicolon();
          return { kind: "return", line, value };
        }
        case "throw":
          return this.throwStatement();
        case "try":
          return this.tryStatement();
      }
    }
    const simple = this.simpleStatement();
    this.semicolon();
    return simple;
  }

  private declaration(): Stmt {
    const line = this.current.line;
    const constant = this.current.text === "const";
    this.index += 1;
    if (this.is("{") || this.is("[")) this.fail("destructuring is not supported", "SL-T002");
    const name = this.name();
    if (!this.eat("=")) this.fail("a variable needs an initializer", "SL-T004", line);
    const init = this.expression();
    if (this.is(",")) this.fail("declare one variable per statement", "SL-T002");
    this.semicolon();
    return { kind: "let", line, name, constant, init };
  }

  /** An assignment, ++/-- or a call; used as a statement and in for headers. */
  private simpleStatement(): Stmt {
    const line = this.current.line;
    if (this.current.kind === "name" && (this.peek(1).text === "++" || this.peek(1).text === "--")) {
      const name = this.name();
      const op = this.current.text === "++" ? "+=" : "-=";
      this.index += 1;
      return { kind: "assign", line, name, op, value: { kind: "number", line, value: 1, integer: true } };
    }
    if (this.is("++") || this.is("--")) this.fail("write `x += 1` instead of prefix ++/--", "SL-T002");
    const target = this.expression();
    const op = ["=", "+=", "-=", "*="].find((candidate) => this.is(candidate)) as AssignOp | undefined;
    if (op === undefined) {
      if (["/=", "%=", "**="].some((candidate) => this.is(candidate))) this.fail(`${this.current.text} is not supported; write x = x … y`, "SL-T002");
      return { kind: "expression", line, value: target };
    }
    if (target.kind !== "name") this.fail("only variables can be assigned; requests and responses are immutable", "SL-T002");
    this.index += 1;
    return { kind: "assign", line, name: target.name, op, value: this.expression() };
  }

  private ifStatement(): Stmt {
    const line = this.current.line;
    this.index += 1;
    const test = this.parenthesized();
    const then = this.body();
    const otherwise = this.eat("else") ? this.body() : undefined;
    return { kind: "if", line, test, then, otherwise };
  }

  private forStatement(): Stmt {
    const line = this.current.line;
    this.index += 1;
    if (this.is("await")) this.fail("`for await` is not supported", "SL-T002");
    this.expect("(");
    if ((this.is("const") || this.is("let")) && this.peek(2).text === "of") {
      this.index += 1;
      const name = this.name();
      this.expect("of");
      const iterable = this.expression();
      this.expect(")");
      return { kind: "forOf", line, name, iterable, body: this.body() };
    }
    if ((this.is("const") || this.is("let")) && this.peek(2).text === "in") this.fail("`for … in` is not supported; use `for … of`", "SL-T002");
    const init = this.is(";") ? undefined : this.is("let") || this.is("const") ? this.declaration() : this.simpleStatement();
    if (init === undefined || init.kind !== "let") this.eat(";");
    if (this.is(";")) this.fail("a for loop needs a condition", "SL-T002");
    const test = this.expression();
    this.expect(";");
    const update = this.is(")") ? undefined : this.simpleStatement();
    this.expect(")");
    return { kind: "for", line, init, test, update, body: this.body() };
  }

  private throwStatement(): Stmt {
    const line = this.current.line;
    this.index += 1;
    if (!this.eat("new") || !this.eat("Error")) this.fail("only `throw new Error(message)` is supported", "SL-T002", line);
    this.expect("(");
    const message = this.is(")") ? ({ kind: "string", line, value: "" } as const) : this.expression();
    this.expect(")");
    this.semicolon();
    return { kind: "throw", line, message };
  }

  private tryStatement(): Stmt {
    const line = this.current.line;
    this.index += 1;
    const body = this.block();
    if (this.is("finally")) this.fail("`finally` is not supported", "SL-T002");
    this.expect("catch");
    if (!this.eat("(")) this.fail("name the caught error: catch (error) { … }", "SL-T002");
    const param = this.name();
    this.expect(")");
    const handler = this.block();
    if (this.is("finally")) this.fail("`finally` is not supported", "SL-T002");
    return { kind: "try", line, body, param, handler };
  }

  private parenthesized(): Expr {
    this.expect("(");
    const value = this.expression();
    this.expect(")");
    return value;
  }

  // ---- expressions

  expression(): Expr {
    const test = this.nullish();
    if (!this.is("?")) return test;
    this.index += 1;
    const then = this.expression();
    this.expect(":");
    return { kind: "conditional", line: test.line, test, then, otherwise: this.expression() };
  }

  private nullish(): Expr {
    let left = this.or();
    while (this.is("??")) {
      this.index += 1;
      left = { kind: "logical", line: left.line, op: "??", left, right: this.or() };
    }
    return left;
  }

  private or(): Expr {
    let left = this.and();
    while (this.is("||")) {
      this.index += 1;
      left = { kind: "logical", line: left.line, op: "||", left, right: this.and() };
    }
    return left;
  }

  private and(): Expr {
    let left = this.equality();
    while (this.is("&&")) {
      this.index += 1;
      left = { kind: "logical", line: left.line, op: "&&", left, right: this.equality() };
    }
    return left;
  }

  private binaryLevel(ops: readonly BinaryOp[], next: () => Expr): Expr {
    let left = next();
    for (;;) {
      const op = ops.find((candidate) => this.is(candidate));
      if (op === undefined) return left;
      this.index += 1;
      left = { kind: "binary", line: left.line, op, left, right: next() };
    }
  }

  private equality(): Expr {
    return this.binaryLevel(["===", "!=="], () => {
      const value = this.relational();
      if (this.is("==") || this.is("!=")) this.fail(`use ${this.current.text}= instead of ${this.current.text}`, "SL-T006");
      return value;
    });
  }

  private relational(): Expr {
    return this.binaryLevel(["<=", ">=", "<", ">"], () => this.additive());
  }

  private additive(): Expr {
    return this.binaryLevel(["+", "-"], () => this.multiplicative());
  }

  private multiplicative(): Expr {
    return this.binaryLevel(["*", "/", "%"], () => this.exponent());
  }

  private exponent(): Expr {
    const base = this.unary();
    if (!this.is("**")) return base;
    this.index += 1;
    return { kind: "binary", line: base.line, op: "**", left: base, right: this.exponent() };
  }

  private unary(): Expr {
    const line = this.current.line;
    const unsupported = UNSUPPORTED_OPERATORS[this.current.text];
    if (unsupported !== undefined && this.current.kind !== "string") this.fail(unsupported, "SL-T002");
    if (this.eat("!")) return { kind: "unary", line, op: "!", value: this.unary() };
    if (this.eat("-")) return { kind: "unary", line, op: "-", value: this.unary() };
    if (this.eat("await")) return { kind: "await", line, value: this.unary() };
    if (this.is("+") || this.is("~")) this.fail(`unary ${this.current.text} is not supported`, "SL-T002");
    return this.postfix();
  }

  private postfix(): Expr {
    let value = this.primary();
    for (;;) {
      const line = this.current.line;
      if (this.eat(".")) {
        value = { kind: "member", line, object: value, name: this.name() };
      } else if (this.is("(")) {
        this.index += 1;
        const args: Expr[] = [];
        while (!this.eat(")")) {
          if (this.is("...")) this.fail("spread is not supported", "SL-T002");
          args.push(this.is("(") && this.arrowAhead() ? this.comparison() : this.expression());
          if (!this.is(")")) this.expect(",");
        }
        value = { kind: "call", line, callee: value, args };
      } else if (this.is("?.")) {
        this.fail("optional chaining is not supported; compare with `undefined` first", "SL-T002");
      } else if (this.is("[")) {
        this.fail("computed member access is not supported; use value.field", "SL-T002");
      } else if (this.is("=>")) {
        this.fail("nested functions are not supported", "SL-T002");
      } else {
        return value;
      }
    }
  }

  private primary(): Expr {
    const token = this.current;
    const line = token.line;
    if (token.kind === "number") {
      this.index += 1;
      const value = Number(token.value);
      return { kind: "number", line, value, integer: Number.isInteger(value) && !/[.eE]/.test(token.value.replace(/^0[xX].*/, "")) };
    }
    if (token.kind === "string") {
      this.index += 1;
      return { kind: "string", line, value: token.value };
    }
    if (token.kind === "template") {
      this.index += 1;
      return this.template(token);
    }
    if (token.kind === "regex") this.fail("regular expressions are not supported", "SL-T002");
    if (token.kind === "name") {
      if (UNSUPPORTED_OPERATORS[token.text] !== undefined) this.fail(UNSUPPORTED_OPERATORS[token.text] ?? "", "SL-T002");
      if (token.text === "function" || token.text === "async") this.fail("nested functions are not supported", "SL-T002");
      if (token.text === "new") this.fail("`new` is only allowed in `throw new Error(message)`", "SL-T002");
      if (token.text === "class") this.fail("classes are not supported", "SL-T002");
      this.index += 1;
      if (token.text === "true" || token.text === "false") return { kind: "boolean", line, value: token.text === "true" };
      if (token.text === "null" || token.text === "undefined") return { kind: "null", line };
      if (this.is("=>")) this.fail("nested functions are not supported", "SL-T002");
      return { kind: "name", line, name: token.text };
    }
    if (this.is("(")) {
      if (this.arrowAhead()) this.fail("nested functions are not supported", "SL-T002");
      return this.parenthesized();
    }
    if (this.is("{")) return this.objectLiteral();
    if (this.is("[")) return this.arrayLiteral();
    if (this.is("/")) this.fail("regular expressions are not supported", "SL-T002");
    return this.fail(`unexpected ${token.text}`);
  }

  /** `(a, b) => a - b` (ascending) or `(a, b) => b - a` (descending), the argument of `toSorted` for numbers. */
  private comparison(): Expr {
    const line = this.current.line;
    const wrong = "the only function allowed is the comparison of toSorted: (a, b) => a - b or (a, b) => b - a";
    this.expect("(");
    const first = this.name();
    if (!this.eat(",")) this.fail(wrong, "SL-T016", line);
    const second = this.name();
    if (!this.eat(")") || !this.eat("=>") || this.current.kind !== "name") this.fail(wrong, "SL-T016", line);
    const left = this.name();
    if (!this.eat("-")) this.fail(wrong, "SL-T016");
    const right = this.name();
    if (first === second || left === right || ![left, right].every((name) => name === first || name === second)) this.fail(wrong, "SL-T016", line);
    return { kind: "compare", line, direction: left === first ? "asc" : "desc" };
  }

  /** True when the "(" at the cursor opens the parameter list of an arrow function. */
  private arrowAhead(): boolean {
    let depth = 0;
    for (let offset = 0; ; offset += 1) {
      const token = this.peek(offset);
      if (token.kind === "end") return false;
      if (token.text === "(") depth += 1;
      if (token.text === ")") {
        depth -= 1;
        if (depth === 0) return this.peek(offset + 1).text === "=>";
      }
    }
  }

  private objectLiteral(): Expr {
    const line = this.current.line;
    this.expect("{");
    const entries: { key: string; value: Expr }[] = [];
    while (!this.eat("}")) {
      if (this.is("...")) this.fail("spread is not supported", "SL-T002");
      if (this.is("[")) this.fail("computed keys are not supported", "SL-T013");
      const keyToken = this.current;
      if (keyToken.kind !== "name" && keyToken.kind !== "string") this.fail(`unexpected ${keyToken.text} in an object literal`, "SL-T013");
      this.index += 1;
      const key = keyToken.value;
      if (this.is("(")) this.fail("methods in object literals are not supported", "SL-T002");
      const hasValue = this.eat(":");
      if (!hasValue && keyToken.kind === "string") this.fail("a quoted key needs a value", "SL-T013");
      entries.push({ key, value: hasValue ? this.expression() : { kind: "name", line: keyToken.line, name: key } });
      if (!this.is("}")) this.expect(",");
    }
    return { kind: "object", line, entries };
  }

  private arrayLiteral(): Expr {
    const line = this.current.line;
    this.expect("[");
    const items: Expr[] = [];
    while (!this.eat("]")) {
      if (this.is("...")) this.fail("spread is not supported", "SL-T002");
      items.push(this.expression());
      if (!this.is("]")) this.expect(",");
    }
    return { kind: "array", line, items };
  }

  private template(token: Token): Expr {
    const raw = token.value;
    const parts: (string | Expr)[] = [];
    let text = "";
    let line = token.line;
    let index = 0;
    while (index < raw.length) {
      if (raw[index] === "\\") {
        text += raw.slice(index, index + 2);
        index += 2;
      } else if (raw.startsWith("${", index)) {
        if (text !== "") parts.push(decodeTemplateText(this.middleware, line, text));
        text = "";
        let depth = 1;
        let end = index + 2;
        for (; end < raw.length && depth > 0; end += 1) {
          if (raw[end] === "{") depth += 1;
          if (raw[end] === "}") depth -= 1;
        }
        const inner = raw.slice(index + 2, end - 1);
        const tokens = tokenize(this.middleware, inner).map((item) => ({ ...item, line: item.line + line - 1 }));
        const parser = new Parser(this.middleware, tokens);
        parts.push(parser.expression());
        if (!parser.atEnd()) parser.fail("unexpected text in a template expression");
        line += (inner.match(/\n/g) ?? []).length;
        index = end;
      } else {
        if (raw[index] === "\n") line += 1;
        text += raw[index] ?? "";
        index += 1;
      }
    }
    if (text !== "") parts.push(decodeTemplateText(this.middleware, line, text));
    return { kind: "template", line: token.line, parts };
  }
}

/** Parses one middleware function from its source text (as produced by Function.prototype.toString after type stripping). */
export function parseMiddleware(name: string, source: string): MiddlewareFunction {
  return new Parser(name, tokenize(name, source)).parseFunction();
}

export function parseLogic(name: string, source: string): MiddlewareFunction {
  return new Parser(name, tokenize(name, source)).parseLogic();
}
