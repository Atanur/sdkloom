// Splits middleware source into tokens. Template literals keep their raw text; the parser reads their `${…}` parts.

import { TranspileError } from "./errors.ts";

export type TokenKind = "name" | "number" | "string" | "template" | "regex" | "punct" | "end";

export interface Token {
  readonly kind: TokenKind;
  readonly text: string;
  /** Decoded value of a string literal; raw body of a template literal. */
  readonly value: string;
  readonly line: number;
  /** 1-based column of the token's first character; synthetic tokens have none. */
  readonly column?: number;
}

const PUNCTUATORS = [
  "===", "!==", "**=", "...", "?.", "??", "**", "=>", "==", "!=", "<=", ">=", "&&", "||", "+=", "-=", "*=", "/=", "%=", "++", "--",
  "(", ")", "{", "}", "[", "]", ",", ";", ":", ".", "?", "+", "-", "*", "/", "%", "<", ">", "=", "!", "&", "|", "^", "~", "@", "#",
];

const ESCAPES: Readonly<Record<string, string>> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v", 0: "\0", "'": "'", '"': '"', "\\": "\\", "`": "`", $: "$" };

function readEscape(source: string, index: number, fail: (message: string) => never): { text: string; next: number } {
  const char = source[index] ?? "";
  if (char === "u") {
    const hex = source.slice(index + 1, index + 5);
    if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail("invalid \\u escape");
    return { text: String.fromCharCode(Number.parseInt(hex, 16)), next: index + 5 };
  }
  if (char === "x") {
    const hex = source.slice(index + 1, index + 3);
    if (!/^[0-9a-fA-F]{2}$/.test(hex)) fail("invalid \\x escape");
    return { text: String.fromCharCode(Number.parseInt(hex, 16)), next: index + 3 };
  }
  const known = ESCAPES[char];
  if (known === undefined) fail(`unknown escape \\${char}`);
  return { text: known, next: index + 1 };
}

const KEYWORDS_BEFORE_EXPRESSION = new Set(["return", "typeof", "case", "do", "else", "in", "of", "new", "delete", "void", "throw", "await", "yield"]);

/** A "/" starts a regular expression where an expression may begin, and is division after a value. */
function regexAllowed(previous: Token | undefined): boolean {
  if (previous === undefined) return true;
  if (previous.kind === "name") return KEYWORDS_BEFORE_EXPRESSION.has(previous.text);
  if (previous.kind === "punct") return ![")", "]", "}"].includes(previous.text);
  return false;
}

export function tokenize(middleware: string, source: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  let line = 1;
  let tokenStart = 0;
  const columnAt = (position: number): number => position - source.lastIndexOf("\n", position - 1);
  const fail = (message: string): never => {
    throw new TranspileError(middleware, line, message, undefined, { column: columnAt(Math.min(index, source.length)) });
  };
  const push = (kind: TokenKind, text: string, value: string, at: number): void => {
    tokens.push({ kind, text, value, line: at, column: columnAt(tokenStart) });
  };

  while (index < source.length) {
    tokenStart = index;
    const char = source[index] ?? "";
    if (char === "\n") {
      line += 1;
      index += 1;
    } else if (/\s/.test(char)) {
      index += 1;
    } else if (source.startsWith("//", index)) {
      while (index < source.length && source[index] !== "\n") index += 1;
    } else if (source.startsWith("/*", index)) {
      const end = source.indexOf("*/", index + 2);
      if (end === -1) fail("unterminated comment");
      line += (source.slice(index, end).match(/\n/g) ?? []).length;
      index = end + 2;
    } else if (/[A-Za-z_$]/.test(char)) {
      const start = index;
      while (index < source.length && /[A-Za-z0-9_$]/.test(source[index] ?? "")) index += 1;
      const text = source.slice(start, index);
      push("name", text, text, line);
    } else if (/[0-9]/.test(char) || (char === "." && /[0-9]/.test(source[index + 1] ?? ""))) {
      const match = /^(?:0[xX][0-9a-fA-F_]+|(?:[0-9][0-9_]*)?\.?[0-9_]*(?:[eE][+-]?[0-9]+)?)/.exec(source.slice(index));
      const text = match?.[0] ?? char;
      push("number", text, text.replaceAll("_", ""), line);
      index += text.length;
    } else if (char === '"' || char === "'") {
      const start = line;
      let value = "";
      index += 1;
      while (source[index] !== char) {
        const current = source[index];
        if (current === undefined || current === "\n") fail("unterminated string");
        if (current === "\\") {
          const escape = readEscape(source, index + 1, fail);
          value += escape.text;
          index = escape.next;
        } else {
          value += current;
          index += 1;
        }
      }
      index += 1;
      push("string", JSON.stringify(value), value, start);
    } else if (char === "/" && regexAllowed(tokens[tokens.length - 1])) {
      const start = index;
      let inClass = false;
      index += 1;
      while (index < source.length && (source[index] !== "/" || inClass)) {
        const current = source[index];
        if (current === "\n") fail("unterminated regular expression");
        if (current === "\\") index += 1;
        else if (current === "[") inClass = true;
        else if (current === "]") inClass = false;
        index += 1;
      }
      index += 1;
      while (/[a-z]/.test(source[index] ?? "")) index += 1;
      push("regex", source.slice(start, index), source.slice(start, index), line);
    } else if (char === "`") {
      const start = line;
      let depth = 0;
      let end = index + 1;
      for (; end < source.length; end += 1) {
        const current = source[end];
        if (current === "\\") end += 1;
        else if (current === "\n") line += 1;
        else if (depth === 0 && current === "`") break;
        else if (current === "$" && source[end + 1] === "{") {
          depth += 1;
          end += 1;
        } else if (current === "}" && depth > 0) depth -= 1;
      }
      if (end >= source.length) fail("unterminated template literal");
      push("template", source.slice(index, end + 1), source.slice(index + 1, end), start);
      index = end + 1;
    } else {
      const punct = PUNCTUATORS.find((candidate) => source.startsWith(candidate, index));
      if (punct === undefined) fail(`unexpected character ${JSON.stringify(char)}`);
      push("punct", punct ?? char, punct ?? char, line);
      index += (punct ?? char).length;
    }
  }
  tokenStart = source.length;
  push("end", "end of source", "", line);
  return tokens;
}

/** Decodes the escapes of a template literal's text segment. */
export function decodeTemplateText(middleware: string, line: number, raw: string): string {
  let value = "";
  for (let index = 0; index < raw.length; ) {
    if (raw[index] === "\\") {
      const escape = readEscape(raw, index + 1, (message) => {
        throw new TranspileError(middleware, line, message);
      });
      value += escape.text;
      index = escape.next;
    } else {
      value += raw[index] ?? "";
      index += 1;
    }
  }
  return value;
}
