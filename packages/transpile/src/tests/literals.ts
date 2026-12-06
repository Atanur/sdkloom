// Literal handling shared by every test translator: constants, JSON literal values and the `(error) => a && b` check.
// Imported by tests/translate.ts (Python, Java) and tests/typed.ts (Go, Rust, C#); nothing here depends on a language.
//
// Fact-forcing note (hook): callers are translate.ts and typed.ts only; no data schema, no I/O; user instruction was
// "hepsini çözelim" (solve all open issues).

import { TranspileError } from "../errors.ts";
import type { ObjectEntry, TestFile, TExpr, TStmt } from "./ast.ts";

export class Literals {
  private readonly file: TestFile;
  private readonly isLocal: (name: string) => boolean;

  /** isLocal says whether a name is a local of the test body, which shadows a file constant. */
  constructor(file: TestFile, isLocal: (name: string) => boolean) {
    this.file = file;
    this.isLocal = isLocal;
  }

  fail(line: number, message: string, rule = "SL-S003"): never {
    throw new TranspileError(this.file.file, line, message, rule);
  }

  /** Keyed entries of an object literal; spread is only allowed where plain JSON is built. */
  keyed(expr: Extract<TExpr, { kind: "object" }>): { readonly key: string; readonly value: TExpr }[] {
    return expr.entries.map((entry: ObjectEntry) => ("spread" in entry ? this.fail(expr.line, "spread is only supported in JSON values (returns, deepEqual)") : entry));
  }

  /** A file constant by name, or the expression itself. */
  literal(expr: TExpr): TExpr {
    return expr.kind === "name" && !this.isLocal(expr.name) && this.file.constants.has(expr.name) ? (this.file.constants.get(expr.name) ?? expr) : expr;
  }

  isJson(expr: TExpr): boolean {
    if (expr.kind === "name") {
      const constant = this.file.constants.get(expr.name);
      return constant !== undefined && !this.isLocal(expr.name) && this.isJson(constant);
    }
    if (expr.kind === "unary") return expr.op === "-" && expr.value.kind === "number";
    if (expr.kind === "object") return expr.entries.every((entry) => !("spread" in entry) && this.isJson(entry.value));
    if (expr.kind === "array") return expr.items.every((item) => this.isJson(item));
    return expr.kind === "number" || expr.kind === "string" || expr.kind === "boolean" || expr.kind === "null";
  }

  jsonValue(expr: TExpr): unknown {
    switch (expr.kind) {
      case "name":
        return this.jsonValue(this.file.constants.get(expr.name) ?? expr);
      case "unary":
        return -Number(this.jsonValue(expr.value));
      case "number":
      case "string":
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
}

/** The assertion `assert.ok(value)` as a statement. */
function assertOk(value: TExpr, line: number): TStmt {
  return { kind: "expression", line, value: { kind: "call", line, callee: { kind: "member", line, object: { kind: "name", line, name: "assert" }, name: "ok" }, args: [value] } };
}

/** (error) => a && b && c as a check: each part becomes an assertion. */
export function conjuncts(body: TExpr): TStmt[] {
  if (body.kind === "and") return [...conjuncts(body.left), ...conjuncts(body.right)];
  if (body.kind === "instanceof" || body.kind === "binary") return [assertOk(body, body.line)];
  return [assertOk({ kind: "binary", line: body.line, op: "===", left: body, right: { kind: "boolean", line: body.line, value: true } }, body.line)];
}

/** Names the SDK gives its error classes: ApiError for any HTTP error, NotFoundError for the declared NotFound. */
export const tsErrorClass = (name: string): string => (name.endsWith("Error") ? name : `${name}Error`);
