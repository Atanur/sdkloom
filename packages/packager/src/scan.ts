// A small lexical scanner for the TypeScript the SDK generators write: enough to find statements, matching brackets and
// string, template and regular expression literals without the TypeScript compiler (which the packages never import).

export type TokenKind = "space" | "comment" | "string" | "template" | "regex" | "number" | "name" | "punct";

export interface Token {
  readonly kind: TokenKind;
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

/** A word after which a `/` starts a regular expression rather than dividing. */
const BEFORE_REGEX = new Set(["return", "typeof", "case", "in", "of", "delete", "void", "throw", "new", "else", "do", "yield", "await", "instanceof"]);
const NAME_START = /[\p{ID_Start}$_]/u;
const NAME_PART = /[\p{ID_Continue}$‌‍]/u;
const DIGIT = /[0-9]/;
const SPACE = /\s/;

function scanString(source: string, start: number): number {
  const quote = source[start];
  let index = start + 1;
  while (index < source.length && source[index] !== quote) index += source[index] === "\\" ? 2 : 1;
  return Math.min(index + 1, source.length);
}

/** The end of a template literal that starts at `start` (a backtick), skipping `${…}` substitutions. */
function scanTemplate(source: string, start: number): number {
  let index = start + 1;
  while (index < source.length && source[index] !== "`") {
    if (source[index] === "\\") index += 2;
    else if (source[index] === "$" && source[index + 1] === "{") index = scan(source, index + 2, true).end;
    else index += 1;
  }
  return Math.min(index + 1, source.length);
}

function scanRegex(source: string, start: number): number {
  let index = start + 1;
  let inClass = false;
  while (index < source.length && (inClass || source[index] !== "/") && source[index] !== "\n") {
    if (source[index] === "\\") index += 1;
    else if (source[index] === "[") inClass = true;
    else if (source[index] === "]") inClass = false;
    index += 1;
  }
  index += 1;
  while (index < source.length && NAME_PART.test(source[index] ?? "")) index += 1;
  return index;
}

/** Tokens of `source` from `from`; with `untilBrace`, stops after the `}` that closes a template substitution. */
export function scan(source: string, from = 0, untilBrace = false): { readonly tokens: Token[]; readonly end: number } {
  const tokens: Token[] = [];
  let depth = 0;
  let index = from;
  let previous: Token | undefined;
  const push = (kind: TokenKind, end: number): void => {
    const token: Token = { kind, text: source.slice(index, end), start: index, end };
    tokens.push(token);
    if (kind !== "space" && kind !== "comment") previous = token;
    index = end;
  };
  while (index < source.length) {
    const char = source[index] ?? "";
    const next = source[index + 1];
    if (SPACE.test(char)) {
      let end = index + 1;
      while (end < source.length && SPACE.test(source[end] ?? "")) end += 1;
      push("space", end);
    } else if (char === "/" && next === "/") {
      const newline = source.indexOf("\n", index);
      push("comment", newline === -1 ? source.length : newline);
    } else if (char === "/" && next === "*") {
      const close = source.indexOf("*/", index + 2);
      push("comment", close === -1 ? source.length : close + 2);
    } else if (char === '"' || char === "'") {
      push("string", scanString(source, index));
    } else if (char === "`") {
      push("template", scanTemplate(source, index));
    } else if (char === "/" && startsRegex(previous)) {
      push("regex", scanRegex(source, index));
    } else if (NAME_START.test(char)) {
      let end = index + 1;
      while (end < source.length && NAME_PART.test(source[end] ?? "")) end += 1;
      push("name", end);
    } else if (DIGIT.test(char) || (char === "." && DIGIT.test(next ?? ""))) {
      let end = index + 1;
      while (end < source.length && /[0-9a-zA-Z_.]/.test(source[end] ?? "")) end += 1;
      push("number", end);
    } else if (char === "=" && next === ">") {
      push("punct", index + 2);
    } else if (char === "." && next === "." && source[index + 2] === ".") {
      push("punct", index + 3);
    } else {
      if (untilBrace && char === "{") depth += 1;
      if (untilBrace && char === "}") {
        if (depth === 0) return { tokens, end: index + 1 };
        depth -= 1;
      }
      push("punct", index + 1);
    }
  }
  return { tokens, end: index };
}

function startsRegex(previous: Token | undefined): boolean {
  if (previous === undefined) return true;
  if (previous.kind === "name") return BEFORE_REGEX.has(previous.text);
  if (previous.kind === "punct") return ![")", "]", "}"].includes(previous.text);
  return false;
}

export const isTrivia = (token: Token): boolean => token.kind === "space" || token.kind === "comment";

const OPEN = new Map([["(", ")"], ["[", "]"], ["{", "}"]]);

/** The index of the bracket that closes the one at `open`; tokens are significant ones only. */
export function matchClose(tokens: readonly Token[], open: number): number {
  const close = OPEN.get(tokens[open]?.text ?? "");
  if (close === undefined) throw new Error("matchClose needs an opening bracket");
  const opening = tokens[open]?.text ?? "";
  let depth = 0;
  for (let index = open; index < tokens.length; index += 1) {
    const text = tokens[index]?.kind === "punct" ? tokens[index]?.text : undefined;
    if (text === opening) depth += 1;
    else if (text === close) {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  throw new Error(`unbalanced "${opening}" at offset ${tokens[open]?.start ?? 0}`);
}

/** The index of the `>` that closes the `<` at `open` (type parameters and arguments), or -1 when it is a comparison. */
export function matchAngle(tokens: readonly Token[], open: number): number {
  let depth = 0;
  for (let index = open; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token?.kind !== "punct") continue;
    if (token.text === "(" || token.text === "[" || token.text === "{") index = matchClose(tokens, index);
    else if (token.text === "<") depth += 1;
    else if (token.text === ">") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

/** Words after which a `{` still belongs to a type (`keyof { … }`), so it does not open a function or class body. */
const TYPE_OPERATORS = new Set(["keyof", "typeof", "extends", "readonly", "is", "asserts", "infer", "unique", "in", "out", "new", "implements"]);

/**
 * Whether the `{` at `index` opens a body (of a function, class, interface or block) rather than an object type: it
 * follows something that can end a type (a name, a literal or a closing bracket), not an operator such as `:` or `<`.
 */
export function opensBody(tokens: readonly Token[], index: number): boolean {
  const before = tokens[index - 1];
  if (before === undefined) return true;
  return (before.kind === "name" && !TYPE_OPERATORS.has(before.text)) || before.kind === "string" || before.kind === "number" || [")", "]", ">", "}"].includes(before.text);
}

const BLOCK_STATEMENTS = new Set(["function", "class", "interface", "enum", "namespace", "module", "if", "for", "while", "try", "switch"]);
const MODIFIERS = new Set(["export", "declare", "async", "abstract", "default"]);

export interface Statement {
  /** Every token of the statement, trivia inside it included. */
  readonly tokens: readonly Token[];
  /** Index of the statement's first token in the whole file's token list (for the comments before it). */
  readonly first: number;
}

/** Splits a file's tokens into its top-level statements; comments and spaces between statements belong to none. */
export function statements(all: readonly Token[]): Statement[] {
  const result: Statement[] = [];
  let index = 0;
  while (index < all.length) {
    const first = all[index];
    if (first === undefined || isTrivia(first)) {
      index += 1;
      continue;
    }
    let depth = 0;
    let keyword: string | undefined;
    let end = index;
    let bodyLike = true;
    const significant: Token[] = [];
    for (; end < all.length; end += 1) {
      const token = all[end];
      if (token === undefined || isTrivia(token)) continue;
      if (keyword === undefined && token.kind === "name" && !MODIFIERS.has(token.text)) keyword = token.text;
      // A statement that starts with `{` is a block; after `export` it is a list of names (`export { a } from "x"`).
      if (keyword === undefined && token.text === "{" && end === index) keyword = "{";
      if (token.kind !== "punct") {
        significant.push(token);
        continue;
      }
      if (token.text === "{" && depth === 0) bodyLike = opensBody(significant, significant.length);
      significant.push(token);
      if (token.text === "(" || token.text === "[" || token.text === "{") depth += 1;
      else if (token.text === ")" || token.text === "]" || token.text === "}") {
        depth -= 1;
        // The `}` of a body ends a function, class or block; the `}` of an object type in a signature does not.
        if (depth === 0 && token.text === "}" && bodyLike && keyword !== undefined && (BLOCK_STATEMENTS.has(keyword) || keyword === "{") && !continues(all, end)) break;
      } else if (token.text === ";" && depth === 0) break;
    }
    const stop = Math.min(end, all.length - 1);
    result.push({ tokens: all.slice(index, stop + 1), first: index });
    index = stop + 1;
  }
  return result;
}

/** Whether the block that closes at `end` continues (`else`, `catch`, `finally`, or the `while` of a do-loop). */
function continues(all: readonly Token[], end: number): boolean {
  const next = all.slice(end + 1).find((token) => !isTrivia(token));
  return next !== undefined && ["else", "catch", "finally"].includes(next.text);
}

/** The line (1-based) of an offset, for error messages. */
export function lineOf(source: string, offset: number): number {
  let line = 1;
  for (let index = 0; index < offset && index < source.length; index += 1) if (source[index] === "\n") line += 1;
  return line;
}
