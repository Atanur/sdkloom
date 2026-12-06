// Public surface of Python sources: `def` and `async def` whose name does not start with "_", at module level or in
// a public (non-underscore) class, including classes nested in public classes. Indentation decides nesting; functions
// inside functions, properties and setters are skipped. `__all__` is not read. Heuristic (see strip.ts).
// Imported by extract.ts.

import { countParams } from "./scan.ts";
import { stripNoise } from "./strip.ts";
import type { Method, SourceFile } from "./types.ts";

const DEF = /^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/;
const CLASS = /^class\s+([A-Za-z_]\w*)/;
const NOT_METHODS = /^@(?:property|[\w.]+\.(?:setter|getter|deleter)|cached_property|functools\.cached_property)\b/;
const RECEIVERS = new Set(["self", "cls", "*", "/"]);

interface Frame {
  readonly indent: number;
  readonly kind: "class" | "def";
  readonly name: string;
  readonly isPublic: boolean;
}

function indentOf(line: string): number {
  const lead = /^[ \t]*/.exec(line)?.[0] ?? "";
  return lead.replace(/\t/g, "    ").length;
}

/** Joins a def or class whose parameter list runs over several lines into one logical line. */
function logicalLines(text: string): { readonly indent: number; readonly text: string }[] {
  const lines = text.split("\n");
  const result: { indent: number; text: string }[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    let current = lines[i] ?? "";
    if (current.trim() === "") continue;
    const indent = indentOf(current);
    let depth = 0;
    const count = (line: string): void => {
      for (const c of line) depth += "([{".includes(c) ? 1 : ")]}".includes(c) ? -1 : 0;
    };
    count(current);
    while (depth > 0 && i + 1 < lines.length) {
      i += 1;
      current += ` ${(lines[i] ?? "").trim()}`;
      count(lines[i] ?? "");
    }
    result.push({ indent, text: current.trim() });
  }
  return result;
}

export function extractPython(files: readonly SourceFile[]): Method[] {
  const methods: Method[] = [];
  for (const file of files) {
    const stack: Frame[] = [];
    let skipNext = false;
    for (const line of logicalLines(stripNoise(file.text, "python"))) {
      while (stack.length > 0 && (stack[stack.length - 1]?.indent ?? 0) >= line.indent) stack.pop();
      if (line.text.startsWith("@")) {
        skipNext = skipNext || NOT_METHODS.test(line.text);
        continue;
      }
      const owner = stack[stack.length - 1];
      const inPublicClasses = stack.every((frame) => frame.kind === "class" && frame.isPublic);
      const def = DEF.exec(line.text);
      const cls = CLASS.exec(line.text);
      if (def !== null) {
        const name = def[1] ?? "";
        if (inPublicClasses && !name.startsWith("_") && !skipNext) {
          const params = countParams(line.text, def[0].length - 1, (param) => RECEIVERS.has(param.split(/[=:]/)[0]?.trim() ?? ""));
          methods.push({ owner: owner?.name ?? "", name, params, file: file.path });
        }
        stack.push({ indent: line.indent, kind: "def", name, isPublic: false });
      } else if (cls !== null) {
        const name = cls[1] ?? "";
        stack.push({ indent: line.indent, kind: "class", name, isPublic: !name.startsWith("_") });
      }
      skipNext = false;
    }
  }
  return methods;
}
