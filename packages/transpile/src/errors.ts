// Transpile errors always name the middleware, the line and, when a subset rule is broken, the rule. They also carry the
// column and a short snippet of the source line with a caret, so an error can be found without counting lines.

export interface ErrorPosition {
  /** 1-based column of the offending token; when only the line is known, the first character of its code. */
  readonly column?: number;
}

const MAX_SNIPPET_WIDTH = 100;

/** The source line `line` (1-based) with a caret under `column`, shortened around the caret to a readable width. */
export function sourceSnippet(source: string, line: number, column: number): string | undefined {
  const text = source.split(/\r?\n/)[line - 1];
  if (text === undefined || text.trim() === "") return undefined;
  const from = column > MAX_SNIPPET_WIDTH - 20 ? column - (MAX_SNIPPET_WIDTH - 20) : 0;
  const shown = text.slice(from, from + MAX_SNIPPET_WIDTH);
  const gutter = `${line}:${column}`;
  const caret = " ".repeat(Math.max(0, column - from - 1)) + "^";
  return `  ${gutter} | ${shown}\n  ${" ".repeat(gutter.length)} | ${caret}`;
}

export class TranspileError extends Error {
  readonly rule: string | undefined;
  readonly line: number;
  /** 1-based column; undefined until known (see ErrorPosition). */
  column: number | undefined;
  /** The offending source line with a caret under the column; undefined when the source was not available. */
  snippet: string | undefined;

  /** subject is a middleware name or a test file path (ending in .ts). */
  constructor(subject: string, line: number, message: string, rule?: string, position?: ErrorPosition) {
    const where = subject.endsWith(".ts") ? subject : `middleware ${subject}`;
    super(`${where}, line ${line}: ${rule === undefined ? "" : `${rule} `}${message} (see spec/subset.md)`);
    this.name = "TranspileError";
    this.rule = rule;
    this.line = line;
    this.column = position?.column;
    this.snippet = undefined;
  }
}

/**
 * Adds the column and the source snippet to an error from `source`, once. An error that knows only its line points at the
 * first character of that line's code.
 */
export function withSource(error: TranspileError, source: string): TranspileError {
  if (error.snippet !== undefined) return error;
  const text = source.split(/\r?\n/)[error.line - 1] ?? "";
  const column = error.column ?? text.length - text.trimStart().length + 1;
  const snippet = sourceSnippet(source, error.line, column);
  if (snippet === undefined) return error;
  error.column = column;
  error.snippet = snippet;
  error.message = `${error.message}\n${snippet}`;
  return error;
}
