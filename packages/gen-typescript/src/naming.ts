// Names and comments in generated TypeScript.

import type { CodeWriter } from "@sdkloom/codegen";

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const COMMENT_LINE = /^\s*(\/\*\*|\*|\/\/)/;

export function quote(text: string): string {
  return JSON.stringify(text);
}

/** An object key: bare when it is an identifier, quoted otherwise ("x-request-id"). */
export function propertyKey(name: string): string {
  return IDENTIFIER.test(name) ? name : quote(name);
}

export function pascal(name: string): string {
  return name
    .split(/[^A-Za-z0-9]+/)
    .filter((part) => part !== "")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
}

/** getOrder → GET_ORDER */
export function constantName(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .toUpperCase();
}

export function errorClassName(name: string): string {
  return name.endsWith("Error") ? name : `${name}Error`;
}

export function memberDoc(doc: string | undefined, deprecated: string | undefined): string[] {
  return [...(doc === undefined ? [] : [doc]), ...(deprecated === undefined ? [] : [`@deprecated ${deprecated}`])];
}

/** Writes a JSDoc block; nothing when there is no text. */
export function docComment(writer: CodeWriter, lines: readonly string[]): void {
  const content = lines.flatMap((line) => line.split("\n")).map((line) => line.replaceAll("*/", "*\\/"));
  const last = content.findLastIndex((line) => line.trim() !== "");
  if (last === -1) return;
  writer.line("/**");
  content.slice(0, last + 1).forEach((line) => writer.line(line === "" ? " *" : ` * ${line}`));
  writer.line(" */");
}

/** Which of `names` appear in code (comments are ignored), in the given order. */
export function usedNames(text: string, names: readonly string[]): string[] {
  const code = text
    .split("\n")
    .filter((line) => !COMMENT_LINE.test(line))
    .join("\n");
  return names.filter((name) => new RegExp(`(^|[^A-Za-z0-9_$.])${name.replace(/\$/g, "\\$")}(?![A-Za-z0-9_$])`).test(code));
}

/** `import { a, type B } from "path";` for the names that are used; nothing when none are. */
export function importLine(writer: CodeWriter, from: string, values: readonly string[], types: readonly string[]): void {
  const specifiers = [...values, ...types.map((name) => `type ${name}`)];
  if (specifiers.length > 0) writer.line(`import { ${specifiers.join(", ")} } from ${quote(from)};`);
}
