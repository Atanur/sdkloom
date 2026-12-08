// Type declarations (.d.ts and .d.cts) for the generated TypeScript SDK, written without the TypeScript compiler: the
// packages have no dependencies, and the SDK's sources follow the `isolatedDeclarations` discipline (every exported
// value has an explicit type), so the declarations can be read off the source: signatures stay, bodies and
// initializers go. A value whose type is not written down is an error naming the file and line, never `any`.

import { isTrivia, lineOf, matchAngle, matchClose, opensBody, scan, statements, type Statement, type Token } from "./scan.ts";

/** The extension relative imports get: ".js" beside ES modules, ".cjs" beside CommonJS ones. */
export type ModuleExtension = ".js" | ".cjs";

const MEMBER_MODIFIERS = new Set(["public", "private", "protected", "static", "readonly", "abstract", "override", "declare", "async", "get", "set", "accessor"]);
const KEPT_MODIFIERS = new Set(["protected", "static", "readonly", "abstract"]);
const PARAMETER_PROPERTY_MODIFIERS = new Set(["public", "private", "protected", "readonly", "override"]);
const INDENT = "    ";

class Context {
  readonly source: string;
  readonly file: string;
  readonly extension: ModuleExtension;
  readonly all: readonly Token[];

  constructor(source: string, file: string, extension: ModuleExtension, all: readonly Token[]) {
    this.source = source;
    this.file = file;
    this.extension = extension;
    this.all = all;
  }

  fail(token: Token | undefined, message: string): never {
    throw new Error(`${this.file}:${lineOf(this.source, token?.start ?? 0)}: cannot write a declaration: ${message}`);
  }

  slice(from: Token, to: Token): string {
    return this.source.slice(from.start, to.end);
  }

  /** The `/** … *​/` comment right before token `index` of the whole file, as lines with their indentation removed. */
  doc(index: number): string[] {
    let at = index - 1;
    while (at >= 0 && this.all[at]?.kind === "space") at -= 1;
    const comment = this.all[at];
    if (comment?.kind !== "comment" || !comment.text.startsWith("/**")) return [];
    return comment.text.split("\n").map((line, position) => (position === 0 ? line.trim() : ` ${line.trim()}`));
  }

  /** The module specifier of an import or export, pointing at the declaration file of the same extension. */
  specifier(literal: string): string {
    const quote = literal[0] ?? '"';
    const value = literal.slice(1, -1);
    return /^\.{1,2}\//.test(value) ? `${quote}${value.replace(/\.ts$/, this.extension)}${quote}` : literal;
  }
}

const sig = (tokens: readonly Token[]): Token[] => tokens.filter((token) => !isTrivia(token));
const is = (token: Token | undefined, text: string): boolean => token !== undefined && token.kind !== "string" && token.text === text;

/** The index of the `{` that opens a body starting at or after `from`, or -1 when the declaration ends with `;` first. */
function bodyBrace(tokens: readonly Token[], from: number): number {
  for (let index = from; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === undefined) break;
    if (is(token, "(") || is(token, "[")) index = matchClose(tokens, index);
    else if (is(token, ";")) return -1;
    else if (is(token, "{")) {
      if (opensBody(tokens, index)) return index;
      index = matchClose(tokens, index);
    }
  }
  return -1;
}

/** The index of the first `text` token outside brackets, or -1. */
function topLevel(tokens: readonly Token[], text: string, from = 0): number {
  for (let index = from; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (is(token, "(") || is(token, "[") || is(token, "{")) index = matchClose(tokens, index);
    else if (is(token, text)) return index;
  }
  return -1;
}

/** Splits tokens at top-level commas. */
function splitCommas(tokens: readonly Token[]): Token[][] {
  const parts: Token[][] = [[]];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === undefined) break;
    if (is(token, "(") || is(token, "[") || is(token, "{")) {
      const close = matchClose(tokens, index);
      parts[parts.length - 1]?.push(...tokens.slice(index, close + 1));
      index = close;
    } else if (is(token, "<") && matchAngle(tokens, index) !== -1) {
      const close = matchAngle(tokens, index);
      parts[parts.length - 1]?.push(...tokens.slice(index, close + 1));
      index = close;
    } else if (is(token, ",")) parts.push([]);
    else parts[parts.length - 1]?.push(token);
  }
  return parts.filter((part) => part.length > 0);
}

function literalType(context: Context, initializer: readonly Token[], widen: boolean): string | undefined {
  const [first, second] = initializer;
  if (initializer.length === 1 && first !== undefined) {
    if (first.kind === "string" || first.kind === "template") return widen ? "string" : first.text;
    if (first.kind === "number") return widen ? "number" : first.text;
    if (first.text === "true" || first.text === "false") return widen ? "boolean" : first.text;
  }
  if (initializer.length === 2 && is(first, "-") && second?.kind === "number") return widen ? "number" : `-${second.text}`;
  void context;
  return undefined;
}

/** The type of a literal written `as const`: `{ a: "x" } as const` is `{ readonly a: "x" }`, `["a", 1] as const` is `readonly ["a", 1]`. */
function constType(context: Context, tokens: readonly Token[]): string | undefined {
  const last = tokens.length - 1;
  if (!(tokens[last]?.text === "const" && tokens[last - 1]?.text === "as")) return undefined;
  const literal = tokens.slice(0, last - 1);
  const open = literal[0];
  if (open === undefined || !(is(open, "{") || is(open, "[")) || matchClose(literal, 0) !== literal.length - 1) return undefined;
  const items = splitCommas(literal.slice(1, -1));
  const rendered = items.map((item) => {
    if (is(open, "[")) return literalType(context, item, false);
    const colon = item.findIndex((token) => is(token, ":"));
    const value = colon === -1 ? undefined : literalType(context, item.slice(colon + 1), false);
    return value === undefined ? undefined : `readonly ${item.slice(0, colon).map((token) => token.text).join("")}: ${value}`;
  });
  if (rendered.some((item) => item === undefined)) return undefined;
  return is(open, "{") ? `{ ${rendered.map((item) => `${item};`).join(" ")} }` : `readonly [${rendered.join(", ")}]`;
}

interface Parameter {
  /** The declaration form: no initializer, optional when it had one. */
  readonly text: string;
  readonly modifiers: readonly string[];
  readonly name: string;
  readonly type: string | undefined;
  readonly optional: boolean;
}

function parameter(context: Context, tokens: readonly Token[]): Parameter {
  const modifiers: string[] = [];
  let at = 0;
  while (at < tokens.length - 1 && PARAMETER_PROPERTY_MODIFIERS.has(tokens[at]?.text ?? "") && !is(tokens[at + 1], ":") && !is(tokens[at + 1], "?") && !is(tokens[at + 1], "=")) {
    modifiers.push(tokens[at]?.text ?? "");
    at += 1;
  }
  const body = tokens.slice(at);
  let equals = -1;
  let angle = 0;
  for (let index = 0; index < body.length; index += 1) {
    const token = body[index];
    if (is(token, "(") || is(token, "[") || is(token, "{")) index = matchClose(body, index);
    else if (is(token, "<")) angle += 1;
    else if (is(token, ">")) angle -= 1;
    else if (is(token, "=") && angle === 0) {
      equals = index;
      break;
    }
  }
  const declared = equals === -1 ? body : body.slice(0, equals);
  const initializer = equals === -1 ? [] : body.slice(equals + 1);
  const colon = topLevel(declared, ":");
  const nameTokens = colon === -1 ? declared : declared.slice(0, colon);
  const typeTokens = colon === -1 ? [] : declared.slice(colon + 1);
  const last = nameTokens[nameTokens.length - 1];
  const optional = is(last, "?") || equals !== -1;
  const name = nameTokens.map((token) => token.text).join("").replace(/\?$/, "");
  let type = typeTokens.length === 0 ? undefined : context.slice(typeTokens[0] as Token, typeTokens[typeTokens.length - 1] as Token);
  if (type === undefined && initializer.length > 0) {
    type = literalType(context, initializer, true);
    if (type === undefined) context.fail(tokens[0], `parameter "${name}" has a default value but no type`);
  }
  const nameText = nameTokens.length === 0 ? "" : context.slice(nameTokens[0] as Token, nameTokens[nameTokens.length - 1] as Token).replace(/\?$/, "");
  const text = `${nameText}${optional ? "?" : ""}${type === undefined ? "" : `: ${type}`}`;
  return { text, modifiers, name, type, optional };
}

/** The parameters between the parentheses at `open`, and the index of the closing one. */
function parameters(context: Context, tokens: readonly Token[], open: number): { readonly list: Parameter[]; readonly close: number } {
  const close = matchClose(tokens, open);
  return { list: splitCommas(tokens.slice(open + 1, close)).map((part) => parameter(context, part)), close };
}

/** `: Type` after a closing parenthesis, up to where the body or `;` starts. */
function returnType(context: Context, tokens: readonly Token[], after: number): { readonly type: string | undefined; readonly end: number; readonly body: number } {
  const body = bodyBrace(tokens, after + 1);
  const semicolon = topLevel(tokens, ";", after + 1);
  const end = body !== -1 ? body : semicolon === -1 ? tokens.length : semicolon;
  if (!is(tokens[after + 1], ":")) return { type: undefined, end, body };
  const typeTokens = tokens.slice(after + 2, end);
  if (typeTokens.length === 0) context.fail(tokens[after + 1], "empty return type");
  return { type: context.slice(typeTokens[0] as Token, typeTokens[typeTokens.length - 1] as Token), end, body };
}

function typeParameters(context: Context, tokens: readonly Token[], at: number): { readonly text: string; readonly next: number } {
  if (!is(tokens[at], "<")) return { text: "", next: at };
  const close = matchAngle(tokens, at);
  if (close === -1) return context.fail(tokens[at], "type parameters are not closed");
  return { text: context.slice(tokens[at] as Token, tokens[close] as Token), next: close + 1 };
}

interface Emitted {
  readonly name: string;
  readonly exported: boolean;
  readonly kind: "type" | "value" | "overload" | "reexport" | "import";
  readonly lines: string[];
}

function declareFunction(context: Context, tokens: readonly Token[], at: number, exported: boolean, doc: string[]): Emitted | undefined {
  let index = at + 1;
  if (is(tokens[index], "*")) index += 1;
  const nameToken = tokens[index];
  if (nameToken?.kind !== "name") return context.fail(nameToken, "a function without a name");
  const generics = typeParameters(context, tokens, index + 1);
  if (!is(tokens[generics.next], "(")) return context.fail(nameToken, `function ${nameToken.text} has no parameters`);
  const { list, close } = parameters(context, tokens, generics.next);
  const result = returnType(context, tokens, close);
  if (result.type === undefined) context.fail(nameToken, `exported function ${nameToken.text} needs a return type`);
  const line = `${exported ? "export " : ""}declare function ${nameToken.text}${generics.text}(${list.map((item) => item.text).join(", ")}): ${result.type};`;
  return { name: nameToken.text, exported, kind: result.body === -1 ? "overload" : "value", lines: [...doc, line] };
}

/** `(a: A, b?: B): R =>` after an `=`, as the function type `(a: A, b?: B) => R`. */
function arrowType(context: Context, tokens: readonly Token[], from: number): string | undefined {
  let index = from;
  if (tokens[index]?.text === "async") index += 1;
  const generics = typeParameters(context, tokens, index);
  if (!is(tokens[generics.next], "(")) return undefined;
  const { list, close } = parameters(context, tokens, generics.next);
  if (!is(tokens[close + 1], ":")) return undefined;
  const arrow = topLevel(tokens, "=>", close + 1);
  if (arrow === -1) return undefined;
  const typeTokens = tokens.slice(close + 2, arrow);
  return `${generics.text}(${list.map((item) => item.text).join(", ")}) => ${context.slice(typeTokens[0] as Token, typeTokens[typeTokens.length - 1] as Token)}`;
}

function declareVariable(context: Context, tokens: readonly Token[], at: number, exported: boolean, doc: string[]): Emitted | undefined {
  const keyword = tokens[at]?.text ?? "const";
  const nameToken = tokens[at + 1];
  if (nameToken?.kind !== "name") return context.fail(nameToken, "only simple variable declarations can be exported");
  const equals = topLevel(tokens, "=", at + 1);
  const colon = topLevel(tokens.slice(0, equals === -1 ? tokens.length : equals), ":", at + 1);
  const end = tokens.length - (is(tokens[tokens.length - 1], ";") ? 1 : 0);
  const initializer = equals === -1 ? [] : tokens.slice(equals + 1, end);
  let type: string;
  if (colon !== -1) {
    const typeTokens = tokens.slice(colon + 1, equals === -1 ? end : equals);
    type = `: ${context.slice(typeTokens[0] as Token, typeTokens[typeTokens.length - 1] as Token)}`;
  } else {
    const literal = literalType(context, initializer, keyword !== "const");
    const first = initializer[0];
    if (literal !== undefined) type = keyword === "const" ? ` = ${literal}` : `: ${literal}`;
    else if (first?.text === "Symbol") type = ": symbol";
    else if (constType(context, initializer) !== undefined) type = `: ${constType(context, initializer)}`;
    else {
      const arrow = arrowType(context, initializer, 0);
      // Only exported values are declarations; the others only serve function bodies.
      if (arrow === undefined) return exported ? context.fail(nameToken, `${nameToken.text} needs a type annotation`) : undefined;
      type = `: ${arrow}`;
    }
  }
  if (exported && splitCommas(tokens.slice(at + 1, end)).length > 1) context.fail(nameToken, "declare one variable per statement");
  return { name: nameToken.text, exported, kind: "value", lines: [...doc, `${exported ? "export " : ""}declare ${keyword} ${nameToken.text}${type};`] };
}

function declareMember(context: Context, tokens: readonly Token[], position: { index: number }, docIndex: (token: Token) => number, emit: (lines: string[]) => void, seen: { overloads: Set<string>; privateEmitted: boolean }): void {
  const start = tokens[position.index];
  let index = position.index;
  const modifiers: string[] = [];
  while (MEMBER_MODIFIERS.has(tokens[index]?.text ?? "") && tokens[index]?.kind === "name") {
    const after = tokens[index + 1];
    if (after === undefined || [":", "=", ";", "?", "!", "(", "<"].includes(after.text)) break;
    modifiers.push(tokens[index]?.text ?? "");
    index += 1;
  }
  if (is(tokens[index], "*")) index += 1;
  const doc = start === undefined ? [] : context.doc(docIndex(start)).map((line) => `${INDENT}${line}`);
  const nameStart = tokens[index];
  let name: string;
  let computed = false;
  let isPrivateName = false;
  if (is(nameStart, "[")) {
    const close = matchClose(tokens, index);
    const inner = tokens.slice(index + 1, close);
    // An index signature `[key: string]: T` stays; a computed name (`[Symbol.iterator]`) is not part of the declared API.
    computed = !(inner.length >= 3 && inner[0]?.kind === "name" && is(inner[1], ":"));
    name = context.slice(nameStart as Token, tokens[close] as Token);
    index = close + 1;
  } else if (is(nameStart, "#")) {
    isPrivateName = true;
    name = `#${tokens[index + 1]?.text ?? ""}`;
    index += 2;
  } else if (nameStart !== undefined && ["name", "string", "number"].includes(nameStart.kind)) {
    name = nameStart.text;
    index += 1;
  } else return context.fail(nameStart, "an unexpected class member");
  const optional = is(tokens[index], "?") ? "?" : "";
  if (optional !== "" || is(tokens[index], "!")) index += 1;

  const isMethod = is(tokens[index], "(") || is(tokens[index], "<");
  const kept = modifiers.filter((modifier) => KEPT_MODIFIERS.has(modifier)).join(" ");
  const prefix = kept === "" ? "" : `${kept} `;
  const accessor = modifiers.includes("get") ? "get " : modifiers.includes("set") ? "set " : "";
  let end: number;
  if (isMethod) {
    const generics = typeParameters(context, tokens, index);
    const { list, close } = parameters(context, tokens, generics.next);
    const result = returnType(context, tokens, close);
    end = result.body !== -1 ? matchClose(tokens, result.body) : result.end;
    if (is(tokens[end + 1], ";")) end += 1;
    if (name === "constructor") {
      const properties = list.filter((item) => item.modifiers.length > 0).flatMap((item) => propertyOfParameter(context, tokens[index] as Token, item));
      emit(properties.map((line) => `${INDENT}${line}`));
      emit([...doc, `${INDENT}constructor(${list.map((item) => item.text).join(", ")});`]);
    } else if (computed) {
      // not part of the declared API
    } else if (isPrivateName) {
      if (!seen.privateEmitted) emit([`${INDENT}#private;`]);
      seen.privateEmitted = true;
    } else if (modifiers.includes("private")) {
      emit([`${INDENT}${prefix}private ${name};`]);
    } else if (result.body !== -1 && seen.overloads.has(name)) {
      // the implementation of an overloaded method is not part of its signatures
    } else {
      if (accessor === "" && result.type === undefined) context.fail(nameStart, `method ${name} needs a return type`);
      if (accessor === "get " && result.type === undefined) context.fail(nameStart, `getter ${name} needs a type`);
      if (result.body === -1) seen.overloads.add(name);
      emit([...doc, `${INDENT}${prefix}${accessor}${name}${optional}${generics.text}(${list.map((item) => item.text).join(", ")})${result.type === undefined ? "" : `: ${result.type}`};`]);
    }
  } else {
    // A property ends at its `;` (or at the end of the class body).
    const semicolon = topLevel(tokens, ";", index);
    end = semicolon === -1 ? tokens.length - 1 : semicolon;
    const equals = topLevel(tokens.slice(0, end), "=", index);
    const colon = is(tokens[index], ":") ? index : -1;
    const typeEnd = equals === -1 ? end : equals;
    const typeTokens = colon === -1 ? [] : tokens.slice(colon + 1, typeEnd);
    const initializer = equals === -1 ? [] : tokens.slice(equals + 1, end);
    if (computed) {
      // not part of the declared API
    } else if (isPrivateName) {
      if (!seen.privateEmitted) emit([`${INDENT}#private;`]);
      seen.privateEmitted = true;
    } else if (modifiers.includes("private")) {
      emit([`${INDENT}${prefix}private ${name};`]);
    } else if (typeTokens.length > 0) {
      emit([...doc, `${INDENT}${prefix}${name}${optional}: ${context.slice(typeTokens[0] as Token, typeTokens[typeTokens.length - 1] as Token)};`]);
    } else {
      const readonly = modifiers.includes("readonly");
      const literal = literalType(context, initializer, !readonly);
      const arrow = literal === undefined ? arrowType(context, initializer, 0) : undefined;
      if (literal === undefined && arrow === undefined) context.fail(nameStart, `property ${name} needs a type annotation`);
      emit([...doc, `${INDENT}${prefix}${name}${optional}${arrow === undefined ? (readonly ? ` = ${literal}` : `: ${literal}`) : `: ${arrow}`};`]);
    }
  }
  position.index = end + 1;
}

function propertyOfParameter(context: Context, at: Token, item: Parameter): string[] {
  if (item.modifiers.includes("private")) return [`private ${item.name};`];
  const kept = item.modifiers.filter((modifier) => KEPT_MODIFIERS.has(modifier)).join(" ");
  if (item.type === undefined) context.fail(at, `constructor parameter ${item.name} needs a type`);
  return [`${kept === "" ? "" : `${kept} `}${item.name}${item.optional ? "?" : ""}: ${item.type};`];
}

function declareClass(context: Context, statement: Statement, tokens: readonly Token[], at: number, exported: boolean, abstract: boolean, doc: string[]): Emitted | undefined {
  const nameToken = tokens[at + 1];
  if (nameToken?.kind !== "name") return context.fail(nameToken, "a class without a name");
  const open = bodyBrace(tokens, at + 2);
  if (open === -1) return context.fail(nameToken, `class ${nameToken.text} has no body`);
  const close = matchClose(tokens, open);
  const heritage = context.slice(tokens[at] as Token, tokens[open - 1] as Token);
  const lines = [...doc, `${exported ? "export " : ""}declare ${abstract ? "abstract " : ""}${heritage} {`];
  const members = tokens.slice(open + 1, close);
  const position = { index: 0 };
  const seen = { overloads: new Set<string>(), privateEmitted: false };
  const docIndex = (token: Token): number => context.all.indexOf(token);
  void statement;
  while (position.index < members.length) {
    if (is(members[position.index], ";")) {
      position.index += 1;
      continue;
    }
    // A static initialization block is not part of the declared API.
    if (members[position.index]?.text === "static" && is(members[position.index + 1], "{")) {
      position.index = matchClose(members, position.index + 1) + 1;
      continue;
    }
    declareMember(context, members, position, docIndex, (memberLines) => lines.push(...memberLines), seen);
  }
  lines.push("}");
  return { name: nameToken.text, exported, kind: "type", lines };
}

function declareImportExport(context: Context, tokens: readonly Token[]): Emitted {
  const text = tokens.map((token) => (token.kind === "string" ? context.specifier(token.text) : token.text)).join("");
  return { name: "", exported: tokens[0]?.text === "export", kind: tokens[0]?.text === "import" ? "import" : "reexport", lines: [text.endsWith(";") ? text : `${text};`] };
}

function declaration(context: Context, statement: Statement): Emitted | undefined {
  const tokens = sig(statement.tokens);
  const first = tokens[0];
  if (first === undefined) return undefined;
  if (first.text === "import") return declareImportExport(context, statement.tokens.filter((token) => token.kind !== "comment"));
  let at = 0;
  const exported = first.text === "export";
  if (exported) at += 1;
  if (tokens[at]?.text === "default") return context.fail(tokens[at], "export default is not supported");
  if (exported && (is(tokens[at], "{") || is(tokens[at], "*") || (tokens[at]?.text === "type" && is(tokens[at + 1], "{")))) return declareImportExport(context, statement.tokens.filter((token) => token.kind !== "comment"));
  let abstract = false;
  while (["declare", "abstract", "async"].includes(tokens[at]?.text ?? "") && tokens[at + 1]?.kind === "name") {
    if (tokens[at]?.text === "abstract") abstract = true;
    at += 1;
  }
  const keyword = tokens[at]?.text;
  const doc = context.doc(statement.first);
  if (keyword === "interface" || keyword === "type") {
    const nameToken = tokens[at + 1];
    const body = tokens.slice(exported ? 1 : 0);
    const text = context.slice(body[0] as Token, body[body.length - 1] as Token);
    const lines = text.split("\n");
    return { name: nameToken?.text ?? "", exported, kind: "type", lines: [...doc, `${exported ? "export " : ""}${lines.join("\n").replace(/;?$/, keyword === "type" ? ";" : "")}`] };
  }
  if (keyword === "function") return declareFunction(context, tokens, at, exported, doc);
  if (keyword === "class") return declareClass(context, statement, tokens, at, exported, abstract, doc);
  if (keyword === "const" || keyword === "let" || keyword === "var") return declareVariable(context, tokens, at, exported, doc);
  if (keyword === "enum" && exported) return context.fail(tokens[at], "enums are not erasable syntax; use a union of literals");
  if (exported) return context.fail(first, `cannot declare "${keyword ?? first.text}"`);
  return undefined;
}

function names(text: string): Set<string> {
  return new Set(scan(text).tokens.filter((token) => token.kind === "name").map((token) => token.text));
}

/** Keeps the imports that the declarations use; the rest only served function bodies. */
function usedImport(line: string, used: ReadonlySet<string>): string | undefined {
  const match = /^import\s+(type\s+)?(?:\*\s+as\s+(\w+)|(\w+)?\s*,?\s*(?:\{([^}]*)\})?)\s+from\s+(["'][^"']+["']);?$/s.exec(line.trim());
  if (match === null) return line;
  const [, typeOnly, namespace, defaultName, list, from] = match;
  if (namespace !== undefined) return used.has(namespace) ? line : undefined;
  const specifiers = (list ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "")
    .filter((item) => used.has(item.split(/\s+as\s+/).pop()?.replace(/^type\s+/, "") ?? item));
  const parts = [...(defaultName !== undefined && used.has(defaultName) ? [defaultName] : []), ...(specifiers.length > 0 ? [`{ ${specifiers.join(", ")} }`] : [])];
  return parts.length === 0 ? undefined : `import ${typeOnly === undefined ? "" : "type "}${parts.join(", ")} from ${from};`;
}

/** The declaration file for one TypeScript source file; `file` names it in error messages. */
export function declarations(source: string, file: string, extension: ModuleExtension = ".js"): string {
  const all = scan(source).tokens;
  const context = new Context(source, file, extension, all);
  const emitted: Emitted[] = [];
  const overloads = new Set<string>();
  for (const statement of statements(all)) {
    const result = declaration(context, statement);
    if (result === undefined) continue;
    if (result.kind === "value" && overloads.has(result.name)) continue;
    if (result.kind === "overload") overloads.add(result.name);
    emitted.push(result);
  }
  const body = emitted.filter((entry) => entry.kind !== "import");
  const imports = emitted.filter((entry) => entry.kind === "import");
  // Types the exported ones refer to are declared too, without being exported.
  const included = new Set<Emitted>(body.filter((entry) => entry.exported));
  for (let grew = true; grew; ) {
    grew = false;
    const used = names([...included].flatMap((entry) => entry.lines).join("\n"));
    for (const entry of body) {
      if (!included.has(entry) && entry.kind === "type" && used.has(entry.name)) {
        included.add(entry);
        grew = true;
      }
    }
  }
  const output = body.filter((entry) => included.has(entry));
  const used = names(output.flatMap((entry) => entry.lines).join("\n"));
  const lines = [
    "// Type declarations emitted by sdkloom. Do not edit.",
    ...imports.flatMap((entry) => entry.lines.map((line) => usedImport(line, used)).filter((line): line is string => line !== undefined)),
    ...output.flatMap((entry) => entry.lines),
    ...(output.some((entry) => !entry.exported) || output.length === 0 ? ["export {};"] : []),
  ];
  return `${lines.join("\n")}\n`;
}
