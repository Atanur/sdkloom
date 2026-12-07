// The syntax tree of the restricted TypeScript subset (spec/subset.md).

export type Expr =
  | { readonly kind: "number"; readonly line: number; readonly value: number; readonly integer: boolean }
  | { readonly kind: "string"; readonly line: number; readonly value: string }
  | { readonly kind: "template"; readonly line: number; readonly parts: readonly (string | Expr)[] }
  | { readonly kind: "boolean"; readonly line: number; readonly value: boolean }
  | { readonly kind: "null"; readonly line: number }
  | { readonly kind: "name"; readonly line: number; readonly name: string }
  | { readonly kind: "member"; readonly line: number; readonly object: Expr; readonly name: string }
  | { readonly kind: "call"; readonly line: number; readonly callee: Expr; readonly args: readonly Expr[] }
  | { readonly kind: "await"; readonly line: number; readonly value: Expr }
  | { readonly kind: "unary"; readonly line: number; readonly op: "!" | "-"; readonly value: Expr }
  | { readonly kind: "binary"; readonly line: number; readonly op: BinaryOp; readonly left: Expr; readonly right: Expr }
  | { readonly kind: "logical"; readonly line: number; readonly op: "&&" | "||" | "??"; readonly left: Expr; readonly right: Expr }
  | { readonly kind: "conditional"; readonly line: number; readonly test: Expr; readonly then: Expr; readonly otherwise: Expr }
  | { readonly kind: "object"; readonly line: number; readonly entries: readonly { readonly key: string; readonly value: Expr }[] }
  | { readonly kind: "array"; readonly line: number; readonly items: readonly Expr[] }
  /** `(a, b) => a - b` or `(a, b) => b - a`: the only function the subset accepts, as the argument of `toSorted`. */
  | { readonly kind: "compare"; readonly line: number; readonly direction: "asc" | "desc" };

export type BinaryOp = "+" | "-" | "*" | "/" | "%" | "**" | "===" | "!==" | "<" | "<=" | ">" | ">=";

export type AssignOp = "=" | "+=" | "-=" | "*=";

export type Stmt =
  | { readonly kind: "let"; readonly line: number; readonly name: string; readonly constant: boolean; readonly init: Expr }
  | { readonly kind: "assign"; readonly line: number; readonly name: string; readonly op: AssignOp; readonly value: Expr }
  | { readonly kind: "if"; readonly line: number; readonly test: Expr; readonly then: readonly Stmt[]; readonly otherwise: readonly Stmt[] | undefined }
  | {
      readonly kind: "for";
      readonly line: number;
      readonly init: Stmt | undefined;
      readonly test: Expr;
      readonly update: Stmt | undefined;
      readonly body: readonly Stmt[];
    }
  | { readonly kind: "forOf"; readonly line: number; readonly name: string; readonly iterable: Expr; readonly body: readonly Stmt[] }
  | { readonly kind: "while"; readonly line: number; readonly test: Expr; readonly body: readonly Stmt[] }
  | { readonly kind: "break"; readonly line: number }
  | { readonly kind: "return"; readonly line: number; readonly value: Expr }
  | { readonly kind: "throw"; readonly line: number; readonly message: Expr }
  | { readonly kind: "try"; readonly line: number; readonly body: readonly Stmt[]; readonly param: string; readonly handler: readonly Stmt[] }
  | { readonly kind: "expression"; readonly line: number; readonly value: Expr };

export interface MiddlewareFunction {
  readonly name: string;
  /** A middleware's (req, next, ctx); a logic function has one parameter, its input, and two empty names. */
  readonly params: readonly [string, string, string];
  readonly body: readonly Stmt[];
  /** A logic function: synchronous, `(input) => …`, no ctx. */
  readonly logic?: true;
}
