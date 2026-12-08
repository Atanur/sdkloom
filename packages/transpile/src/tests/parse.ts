// Parses a TypeScript test file in the test subset. Types are stripped first with Node's own stripTypeScriptTypes.

import { stripTypeScriptTypes } from "node:module";
import { TranspileError, withSource } from "../errors.ts";
import { tokenize, type Token } from "../lexer.ts";
import type { ObjectEntry, TestCase, TestFile, TExpr, TStmt } from "./ast.ts";

/** Node marks stripTypeScriptTypes experimental; its one-time warning is noise in `sdkloom test` output. */
function stripTypes(source: string): string {
  const original = process.emitWarning;
  process.emitWarning = () => undefined;
  try {
    return stripTypeScriptTypes(source, { mode: "strip" });
  } finally {
    process.emitWarning = original;
  }
}

class TestParser {
  private index = 0;
  private readonly file: string;
  private readonly tokens: readonly Token[];

  constructor(file: string, tokens: readonly Token[]) {
    this.file = file;
    this.tokens = tokens;
  }

  get current(): Token {
    return this.tokens[Math.min(this.index, this.tokens.length - 1)] ?? { kind: "end", text: "end", value: "", line: 1 };
  }

  peek(offset: number): Token {
    return this.tokens[Math.min(this.index + offset, this.tokens.length - 1)] ?? this.current;
  }

  fail(message: string, rule?: string, line = this.current.line): never {
    throw new TranspileError(this.file, line, message, rule);
  }

  is(text: string): boolean {
    return (this.current.kind === "punct" || this.current.kind === "name") && this.current.text === text;
  }

  eat(text: string): boolean {
    if (!this.is(text)) return false;
    this.index += 1;
    return true;
  }

  expect(text: string): void {
    if (!this.eat(text)) this.fail(`expected ${text} but found ${this.current.text}`);
  }

  name(): string {
    if (this.current.kind !== "name") this.fail(`expected a name but found ${this.current.text}`);
    const text = this.current.text;
    this.index += 1;
    return text;
  }

  atEnd(): boolean {
    return this.current.kind === "end";
  }

  /** Index just after the bracket that closes the one at the cursor. */
  matching(): number {
    let depth = 0;
    for (let at = this.index; at < this.tokens.length; at += 1) {
      const token = this.tokens[at];
      if (token?.kind !== "punct") continue;
      if (token.text === "(" || token.text === "{" || token.text === "[") depth += 1;
      if (token.text === ")" || token.text === "}" || token.text === "]") {
        depth -= 1;
        if (depth === 0) return at + 1;
      }
    }
    return this.fail("missing closing bracket");
  }

  // ---- statements inside a test

  statement(): TStmt {
    const line = this.current.line;
    if (this.eat("const")) {
      if (this.eat("{")) {
        const names: string[] = [];
        while (!this.eat("}")) {
          names.push(this.name());
          if (!this.is("}")) this.expect(",");
        }
        this.expect("=");
        const call = this.expression();
        if (call.kind !== "call" || call.callee.kind !== "name" || call.callee.name !== "mockClient" || names.length === 0 || names.some((name) => name !== "client" && name !== "mock")) {
          this.fail("destructuring is only supported as const { client, mock } = mockClient(config)", "SL-S002", line);
        }
        this.eat(";");
        return { kind: "mockClient", line, client: "client", mock: "mock", config: call.args[0] };
      }
      const name = this.name();
      this.expect("=");
      const value = this.expression();
      this.eat(";");
      return { kind: "const", line, name, value };
    }
    for (const word of ["let", "var", "if", "for", "while", "function", "return", "try", "throw", "switch"]) {
      if (this.is(word)) this.fail(`\`${word}\` is not supported in tests`, "SL-S002");
    }
    const value = this.expression();
    this.eat(";");
    return { kind: "expression", line, value };
  }

  // ---- expressions

  expression(): TExpr {
    if (this.arrowAhead()) return this.arrow();
    if (this.is("async") || this.is("function")) this.fail("only arrow functions are supported in tests", "SL-S002");
    let left = this.unary();
    for (;;) {
      const line = left.line;
      if (this.eat("===")) left = { kind: "binary", line, op: "===", left, right: this.unary() };
      else if (this.eat("!==")) left = { kind: "binary", line, op: "!==", left, right: this.unary() };
      else if (this.eat("??")) left = { kind: "coalesce", line, left, right: this.unary() };
      else if (this.eat("instanceof")) left = { kind: "instanceof", line, value: left, type: this.unary() };
      else if (this.eat("&&")) left = { kind: "and", line, left, right: this.expression() };
      else break;
    }
    for (const op of ["||", "?", "+", "-", "*", "/", "<", ">", "<=", ">=", "==", "!=", "in"]) {
      if (this.is(op)) this.fail(`${op} is not supported in tests`, "SL-S003");
    }
    return left;
  }

  private arrow(): TExpr {
    const line = this.current.line;
    const params: string[] = [];
    if (this.current.kind === "name") {
      params.push(this.name());
    } else {
      this.expect("(");
      while (!this.eat(")")) {
        params.push(this.name());
        if (!this.is(")")) this.expect(",");
      }
    }
    this.expect("=>");
    if (!this.eat("{")) return { kind: "arrow", line, params, body: this.expression() };
    const statements: TStmt[] = [];
    while (!this.eat("}")) {
      if (this.atEnd()) this.fail("missing }");
      const at = this.current.line;
      if (this.eat("return")) {
        statements.push({ kind: "return", line: at, value: this.expression() });
        this.eat(";");
      } else {
        statements.push(this.statement());
      }
    }
    return { kind: "block", line, params, statements };
  }

  private arrowAhead(): boolean {
    if (this.current.kind === "name") return this.peek(1).text === "=>";
    if (!this.is("(")) return false;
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

  private unary(): TExpr {
    const line = this.current.line;
    if (this.eat("await")) return { kind: "await", line, value: this.unary() };
    if (this.eat("-")) return { kind: "unary", line, op: "-", value: this.unary() };
    if (this.eat("!")) return { kind: "unary", line, op: "!", value: this.unary() };
    if (this.eat("new")) {
      const name = this.name();
      return this.postfix({ kind: "new", line, name, args: this.is("(") ? this.args() : [] });
    }
    if (this.is("typeof")) this.fail("`typeof` is not supported in tests", "SL-S003");
    return this.postfix();
  }

  private postfix(start?: TExpr): TExpr {
    let value = start ?? this.primary();
    for (;;) {
      const line = this.current.line;
      if (this.eat(".") || this.eat("?.")) {
        if (this.is("[")) {
          this.index += 1;
          const index = this.expression();
          this.expect("]");
          value = { kind: "index", line, object: value, index };
        } else if (this.is("(")) {
          value = { kind: "call", line, callee: value, args: this.args() };
        } else {
          value = { kind: "member", line, object: value, name: this.name() };
        }
      } else if (this.is("[")) {
        this.index += 1;
        const index = this.expression();
        this.expect("]");
        value = { kind: "index", line, object: value, index };
      } else if (this.is("(")) {
        value = { kind: "call", line, callee: value, args: this.args() };
      } else {
        return value;
      }
    }
  }

  private args(): TExpr[] {
    this.expect("(");
    const args: TExpr[] = [];
    while (!this.eat(")")) {
      if (this.is("...")) this.fail("spread is not supported in tests", "SL-S003");
      args.push(this.expression());
      if (!this.is(")")) this.expect(",");
    }
    return args;
  }

  private primary(): TExpr {
    const token = this.current;
    const line = token.line;
    if (token.kind === "number") {
      this.index += 1;
      return { kind: "number", line, value: Number(token.value), text: token.value };
    }
    if (token.kind === "string") {
      this.index += 1;
      return { kind: "string", line, value: token.value };
    }
    if (token.kind === "regex") {
      this.index += 1;
      const close = token.value.lastIndexOf("/");
      return { kind: "regex", line, pattern: token.value.slice(1, close), flags: token.value.slice(close + 1) };
    }
    if (token.kind === "template") {
      if (token.value.includes("${")) this.fail("template literals with ${…} are not supported in tests", "SL-S003");
      this.index += 1;
      return { kind: "string", line, value: token.value };
    }
    if (token.kind === "name") {
      this.index += 1;
      if (token.text === "true" || token.text === "false") return { kind: "boolean", line, value: token.text === "true" };
      if (token.text === "null" || token.text === "undefined") return { kind: "null", line };
      return { kind: "name", line, name: token.text };
    }
    if (this.eat("(")) {
      const value = this.expression();
      this.expect(")");
      return value;
    }
    if (this.eat("{")) {
      const entries: ObjectEntry[] = [];
      while (!this.eat("}")) {
        if (this.eat("...")) {
          entries.push({ spread: this.expression() });
          if (!this.is("}")) this.expect(",");
          continue;
        }
        const key = this.current;
        if (key.kind !== "name" && key.kind !== "string") this.fail(`unexpected ${key.text} in an object literal`, "SL-S003");
        this.index += 1;
        entries.push({ key: key.value, value: this.eat(":") ? this.expression() : { kind: "name", line: key.line, name: key.value } });
        if (!this.is("}")) this.expect(",");
      }
      return { kind: "object", line, entries };
    }
    if (this.eat("[")) {
      const items: TExpr[] = [];
      while (!this.eat("]")) {
        if (this.is("...")) this.fail("spread is not supported in tests", "SL-S003");
        items.push(this.expression());
        if (!this.is("]")) this.expect(",");
      }
      return { kind: "array", line, items };
    }
    if (this.is("/")) this.fail("regular expressions are not supported in tests", "SL-S003");
    return this.fail(`unexpected ${token.text}`, "SL-S003");
  }

  // ---- file level

  parseFile(): TestFile {
    const imports = new Map<string, string>();
    const constants = new Map<string, TExpr>();
    const tests: TestCase[] = [];
    while (!this.atEnd()) {
      const line = this.current.line;
      if (this.eat("import")) {
        this.parseImport(imports, line);
      } else if (this.is("const") && this.peek(1).kind === "name" && this.peek(2).text === "=") {
        this.index += 1;
        const name = this.name();
        this.expect("=");
        constants.set(name, this.expression());
        this.eat(";");
      } else if (this.is("test") && this.peek(1).text === "(") {
        tests.push(this.parseTest());
      } else {
        this.fail("a test file has imports, `const` literals and test(…) calls at the top level", "SL-S001");
      }
    }
    return { file: this.file, imports, constants, tests };
  }

  private parseImport(imports: Map<string, string>, line: number): void {
    const names: [string, string][] = [];
    if (this.current.kind === "name" && !this.is("type")) {
      const local = this.name();
      names.push([local, local]);
      this.eat(",");
    }
    if (this.eat("{")) {
      while (!this.eat("}")) {
        if (this.eat("type")) {
          this.name();
        } else {
          const imported = this.name();
          names.push([this.eat("as") ? this.name() : imported, imported]);
        }
        if (!this.is("}")) this.expect(",");
      }
    }
    this.expect("from");
    const module = this.current.value;
    this.index += 1;
    this.eat(";");
    if (module === "node:test" || module === "node:assert/strict" || module === "node:assert") return;
    if (!/(^|\/)(index|testing)\.ts$/.test(module)) this.fail(`only node:test, node:assert/strict and the generated SDK can be imported, not ${module}`, "SL-S001", line);
    names.forEach(([local, imported]) => imports.set(local, imported));
  }

  private parseTest(): TestCase {
    const line = this.current.line;
    this.expect("test");
    this.expect("(");
    const nameToken = this.current;
    if (nameToken.kind !== "string" && nameToken.kind !== "template") this.fail("a test needs a string name", "SL-S001");
    this.index += 1;
    this.expect(",");
    this.eat("async");
    this.expect("(");
    this.expect(")");
    this.expect("=>");
    if (!this.is("{")) this.fail("a test body is a block", "SL-S001");
    const end = this.matching();
    const inner = [...this.tokens.slice(this.index + 1, end - 1), { kind: "end" as const, text: "end", value: "", line: this.tokens[end - 1]?.line ?? line }];
    this.index = end;
    this.expect(")");
    this.eat(";");
    const body = new TestParser(this.file, inner);
    try {
      const statements: TStmt[] = [];
      while (!body.atEnd()) statements.push(body.statement());
      return { name: nameToken.value, line, body: statements };
    } catch (error: unknown) {
      if (error instanceof TranspileError) return { name: nameToken.value, line, body: { skipped: error.message } };
      throw error;
    }
  }
}

/** Parses a test file; a whole-file problem throws TranspileError, a problem inside one test only skips that test. */
export function parseTestFile(file: string, source: string): TestFile {
  try {
    return new TestParser(file, tokenize(file, stripTypes(source))).parseFile();
  } catch (error: unknown) {
    throw error instanceof TranspileError ? withSource(error, source) : error;
  }
}
