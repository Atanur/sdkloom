// Transpile errors always name the middleware, the line and, when a subset rule is broken, the rule.

export class TranspileError extends Error {
  readonly rule: string | undefined;
  readonly line: number;

  /** subject is a middleware name or a test file path (ending in .ts). */
  constructor(subject: string, line: number, message: string, rule?: string) {
    const where = subject.endsWith(".ts") ? subject : `middleware ${subject}`;
    super(`${where}, line ${line}: ${rule === undefined ? "" : `${rule} `}${message} (see spec/subset.md)`);
    this.name = "TranspileError";
    this.rule = rule;
    this.line = line;
  }
}
