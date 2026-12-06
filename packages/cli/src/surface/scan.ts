// Declaration scanner shared by the brace languages (TypeScript, Java, C#, Rust): walks comment-free text, cuts it
// into declaration headers at `;`, `{` and `}` outside parentheses and generics, and keeps a stack of scopes so a
// method header is only looked at inside the type that declares it. Bodies of everything else are skipped.
// Imported by the extractors in this folder.

export type ScopeKind = "type" | "transparent" | "opaque";

export interface Scope {
  readonly kind: ScopeKind;
  /** Class, interface, trait or impl type name; "" for transparent scopes (namespaces, modules). */
  readonly name: string;
  /** Whether members of this type are public by default (interfaces, traits). */
  readonly implicitPublic: boolean;
  /** Whether the type itself is part of the public API; members of a non-public type are ignored. */
  readonly exposed: boolean;
}

export const OPAQUE: Scope = { kind: "opaque", name: "", implicitPublic: false, exposed: false };
export const TRANSPARENT: Scope = { kind: "transparent", name: "", implicitPublic: false, exposed: true };

/** Called for every header. `opensBlock` says whether a `{` follows; return a scope for it, or undefined to skip the block. */
export type Visit = (header: string, parent: Scope | undefined, opensBlock: boolean) => Scope | undefined;

const isWordChar = (c: string | undefined): boolean => c !== undefined && /[\w\]>]/.test(c);

/** Index of the `}` matching the `{` at `open`; the end of the text when unbalanced. */
function skipBlock(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === "{") depth += 1;
    else if (text[i] === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return text.length;
}

export function scanDeclarations(text: string, visit: Visit): void {
  const stack: Scope[] = [];
  let start = 0;
  let paren = 0;
  let angle = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === "(" || c === "[") paren += 1;
    else if (c === ")" || c === "]") paren = Math.max(0, paren - 1);
    else if (c === "<" && isWordChar(text[i - 1]) && text[i + 1] !== "=" && text[i + 1] !== "<") angle += 1;
    else if (c === ">" && angle > 0 && text[i - 1] !== "=" && text[i - 1] !== "-") angle -= 1;
    else if (paren === 0 && (c === ";" || ((c === "{" || c === "}") && angle === 0))) {
      const header = text.slice(start, i).trim();
      const top = stack[stack.length - 1];
      if (c === "}") stack.pop();
      else if (c === ";") {
        if (header !== "") visit(header, top, false);
      } else {
        const scope = visit(header, top, true) ?? OPAQUE;
        if (scope.kind === "opaque") i = skipBlock(text, i);
        else stack.push(scope);
      }
      start = i + 1;
      paren = 0;
      angle = 0;
    }
  }
}

/** The text between the parenthesis at `open` and its partner. */
export function parenContents(text: string, open: number): string {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === "(") depth += 1;
    else if (text[i] === ")") {
      depth -= 1;
      if (depth === 0) return text.slice(open + 1, i);
    }
  }
  return text.slice(open + 1);
}

/** Splits a parameter list at top-level commas (not inside brackets, braces or generics). */
export function splitParams(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (let i = 0; i < list.length; i += 1) {
    const c = list[i] ?? "";
    if ("([{<".includes(c)) depth += 1;
    else if (")]}".includes(c) || (c === ">" && list[i - 1] !== "-" && list[i - 1] !== "=")) depth = Math.max(0, depth - 1);
    if (c === "," && depth === 0) {
      parts.push(current);
      current = "";
    } else current += c;
  }
  parts.push(current);
  return parts.map((part) => part.trim()).filter((part) => part !== "");
}

/** Number of parameters of the list opened at `open`, after removing the ones `ignore` accepts (receivers, contexts). */
export function countParams(text: string, open: number, ignore: (param: string) => boolean = () => false): number {
  return splitParams(parenContents(text, open)).filter((param) => !ignore(param)).length;
}

const MODIFIERS = new Set(["public", "private", "protected", "internal", "static", "final", "abstract", "sealed", "virtual", "override", "async", "extern", "unsafe", "new", "readonly", "synchronized", "native", "strictfp", "default", "partial", "const", "transient", "volatile"]);

export interface Signature {
  readonly name: string;
  readonly modifiers: readonly string[];
  /** Index of the "(" that opens the parameter list. */
  readonly open: number;
}

/**
 * Parses a Java or C# method header: `[annotations] modifiers [<T>] ReturnType name(`. Returns undefined for
 * constructors (no return type), fields and properties (no "(" before an "="), operators and anything without a return type.
 */
export function methodSignature(header: string): Signature | undefined {
  let text = header;
  for (let previous = ""; previous !== text; ) {
    previous = text;
    text = text.replace(/<[^<>()]*>/g, " ");
  }
  text = text.replace(/@[\w.]+\s*(\([^()]*\))?/g, " ").replace(/\[[^\]]*\]/g, " ");
  const open = text.indexOf("(");
  if (open === -1) return undefined;
  const before = text.slice(0, open);
  if (/[=]|\boperator\b|\bdelegate\b/.test(before)) return undefined;
  const tokens = before.replace(/^[\s,]+/, "").trim().split(/\s+/).filter((token) => token !== "");
  const name = tokens[tokens.length - 1];
  if (name === undefined || !/^[A-Za-z_]\w*$/.test(name) || tokens.length < 2) return undefined;
  const preceding = tokens.slice(0, -1);
  if (preceding.every((token) => MODIFIERS.has(token))) return undefined;
  return { name, modifiers: preceding.filter((token) => MODIFIERS.has(token)), open: headerOffset(header, name) };
}

/** Position in the original header of the "(" after `name` (the stripped copy has different offsets). */
function headerOffset(header: string, name: string): number {
  const found = new RegExp(`\\b${name}\\s*(?:<[^()]*>)?\\s*\\(`).exec(header);
  return found === null ? header.indexOf("(") : found.index + found[0].length - 1;
}
