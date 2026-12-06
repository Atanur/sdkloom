// Public surface of TypeScript sources: methods of exported classes and interfaces, exported functions and
// exported `const f = (...) =>` functions. Heuristic (see strip.ts and scan.ts):
//  - "exported" means `export` on the declaration or a name in an `export { A, B as C }` list; `export default` counts;
//  - class members are public unless marked private/protected or named `#x` or `_x`; getters, setters and
//    constructors are not methods, and arrow-function class fields (`x = () => …`) are not seen;
//  - overloads of one name are merged by the comparison step.
// Imported by extract.ts.

import { OPAQUE, TRANSPARENT, countParams, scanDeclarations, type Scope } from "./scan.ts";
import { stripNoise } from "./strip.ts";
import type { Method, SourceFile } from "./types.ts";

const CLASS = /^(?:@[\w.]+(?:\([^)]*\))?\s*)*(export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/;
const INTERFACE = /^(export\s+)?(?:declare\s+)?interface\s+([A-Za-z_$][\w$]*)/;
const FUNCTION = /^(export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*(?:<[^()]*>)?\s*\(/;
const ARROW = /^export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:function\b[^(]*)?\(/;
const MEMBER = /^(?:@[\w.]+(?:\([^)]*\))?\s*)*((?:(?:public|private|protected|static|async|abstract|override|readonly|declare)\s+)*)\*?\s*([A-Za-z_$#][\w$]*)\s*\??\s*(?:<[^()]*>)?\s*\(/;
const EXPORT_LIST = /\bexport\s*\{([^}]*)\}/g;

function exportedNames(text: string): Set<string> {
  const names = new Set<string>();
  for (const list of text.matchAll(EXPORT_LIST)) {
    for (const item of (list[1] ?? "").split(",")) {
      const local = item.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0]?.trim();
      if (local !== undefined && local !== "") names.add(local);
    }
  }
  for (const found of text.matchAll(/\bexport\s+default\s+([A-Za-z_$][\w$]*)\s*;/g)) names.add(found[1] ?? "");
  return names;
}

/** Candidate statements of a header: without semicolons a field and the method after it share one header, so try each line start. */
function candidates(header: string): string[] {
  const lines = header.split("\n");
  const result: string[] = [];
  let depth = 0;
  for (let k = 0; k < lines.length; k += 1) {
    if (depth === 0) result.push(lines.slice(k).join("\n").trim());
    for (const c of lines[k] ?? "") depth += c === "(" || c === "[" || c === "{" ? 1 : c === ")" || c === "]" || c === "}" ? -1 : 0;
  }
  return result;
}

function member(header: string, scope: Scope, file: string): Method | undefined {
  for (const text of candidates(header)) {
    const found = MEMBER.exec(text);
    const name = found?.[2];
    if (found === null || name === undefined || name === "constructor" || name.startsWith("#") || name.startsWith("_")) continue;
    const modifiers = found[1] ?? "";
    if (/\b(private|protected)\b/.test(modifiers)) continue;
    return { owner: scope.name, name, params: countParams(text, found[0].length - 1, (param) => /^this\s*:/.test(param)), file };
  }
  return undefined;
}

export function extractTypeScript(files: readonly SourceFile[]): Method[] {
  const methods: Method[] = [];
  for (const file of files) {
    const text = stripNoise(file.text, "typescript");
    const exported = exportedNames(text);
    scanDeclarations(text, (header, parent, opensBlock) => {
      if (parent?.kind === "type") {
        if (!parent.exposed) return OPAQUE;
        const found = member(header, parent, file.path);
        if (found !== undefined) methods.push(found);
        return undefined;
      }
      const type = CLASS.exec(header) ?? INTERFACE.exec(header);
      if (type !== null) {
        const name = type[2] ?? "";
        const isInterface = INTERFACE.test(header) && !CLASS.test(header);
        return opensBlock ? { kind: "type", name, implicitPublic: isInterface, exposed: type[1] !== undefined || exported.has(name) } : undefined;
      }
      const fn = FUNCTION.exec(header);
      if (fn !== null) {
        const name = fn[2] ?? "";
        if (fn[1] !== undefined || exported.has(name)) methods.push({ owner: "", name, params: countParams(header, fn[0].length - 1, (param) => /^this\s*:/.test(param)), file: file.path });
        return undefined;
      }
      const arrow = ARROW.exec(header);
      if (arrow !== null) methods.push({ owner: "", name: arrow[1] ?? "", params: countParams(header, arrow[0].length - 1), file: file.path });
      return /^(?:export\s+)?(?:declare\s+)?(?:namespace|module)\s/.test(header) && opensBlock ? TRANSPARENT : undefined;
    });
  }
  return methods;
}
