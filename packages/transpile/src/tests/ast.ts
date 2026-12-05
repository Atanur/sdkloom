// The syntax tree of a test file in the test subset (spec/subset.md, "Tests").

export type TExpr =
  | { readonly kind: "number"; readonly line: number; readonly value: number; readonly text: string }
  | { readonly kind: "string"; readonly line: number; readonly value: string }
  | { readonly kind: "boolean"; readonly line: number; readonly value: boolean }
  | { readonly kind: "null"; readonly line: number }
  | { readonly kind: "name"; readonly line: number; readonly name: string }
  | { readonly kind: "member"; readonly line: number; readonly object: TExpr; readonly name: string }
  | { readonly kind: "index"; readonly line: number; readonly object: TExpr; readonly index: TExpr }
  | { readonly kind: "call"; readonly line: number; readonly callee: TExpr; readonly args: readonly TExpr[] }
  | { readonly kind: "await"; readonly line: number; readonly value: TExpr }
  | { readonly kind: "unary"; readonly line: number; readonly op: "-" | "!"; readonly value: TExpr }
  | { readonly kind: "binary"; readonly line: number; readonly op: "===" | "!=="; readonly left: TExpr; readonly right: TExpr }
  | { readonly kind: "object"; readonly line: number; readonly entries: readonly ObjectEntry[] }
  | { readonly kind: "array"; readonly line: number; readonly items: readonly TExpr[] }
  | { readonly kind: "arrow"; readonly line: number; readonly params: readonly string[]; readonly body: TExpr }
  | { readonly kind: "block"; readonly line: number; readonly params: readonly string[]; readonly statements: readonly TStmt[] }
  | { readonly kind: "new"; readonly line: number; readonly name: string; readonly args: readonly TExpr[] }
  | { readonly kind: "coalesce"; readonly line: number; readonly left: TExpr; readonly right: TExpr }
  | { readonly kind: "and"; readonly line: number; readonly left: TExpr; readonly right: TExpr }
  | { readonly kind: "instanceof"; readonly line: number; readonly value: TExpr; readonly type: TExpr }
  | { readonly kind: "regex"; readonly line: number; readonly pattern: string; readonly flags: string };

export type ObjectEntry = { readonly key: string; readonly value: TExpr } | { readonly spread: TExpr };

export type TStmt =
  | { readonly kind: "const"; readonly line: number; readonly name: string; readonly value: TExpr }
  | { readonly kind: "mockClient"; readonly line: number; readonly client: string; readonly mock: string; readonly config: TExpr | undefined }
  | { readonly kind: "expression"; readonly line: number; readonly value: TExpr }
  | { readonly kind: "return"; readonly line: number; readonly value: TExpr };

export interface TestCase {
  readonly name: string;
  readonly line: number;
  /** The parsed body, or why the test is outside the subset. */
  readonly body: readonly TStmt[] | { readonly skipped: string };
}

export interface TestFile {
  readonly file: string;
  /** Local name → imported name, for names imported from the generated SDK. */
  readonly imports: ReadonlyMap<string, string>;
  readonly constants: ReadonlyMap<string, TExpr>;
  readonly tests: readonly TestCase[];
}
