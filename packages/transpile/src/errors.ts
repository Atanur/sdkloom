// Transpile errors always name the middleware, the line and, when a subset rule is broken, the rule.

export class TranspileError extends Error {
  readonly rule: string | undefined;
  readonly line: number;

  constructor(middleware: string, line: number, message: string, rule?: string) {
    super(`middleware ${middleware}, line ${line}: ${rule === undefined ? "" : `${rule} `}${message} (see spec/subset.md)`);
    this.name = "TranspileError";
    this.rule = rule;
    this.line = line;
  }
}
