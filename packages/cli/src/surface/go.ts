// Public surface of Go sources: exported methods on exported types, exported funcs and the methods of exported
// interfaces. Assumes gofmt layout (`func` and `type` start a line). A leading `context.Context` parameter is not counted.
// Heuristic (see strip.ts). Imported by extract.ts.

import { countParams } from "./scan.ts";
import { stripNoise } from "./strip.ts";
import type { Method, SourceFile } from "./types.ts";

const METHOD = /^func\s*\(\s*(?:[A-Za-z_]\w*\s+)?\*?\s*([A-Za-z_]\w*)(?:\[[^\]]*\])?\s*\)\s*([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*\(/gm;
const FUNC = /^func\s+([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*\(/gm;
const INTERFACE = /^type\s+([A-Z]\w*)(?:\[[^\]]*\])?\s+interface\s*\{/gm;
const INTERFACE_METHOD = /^\s*([A-Z]\w*)\s*\(/;

const isExported = (name: string): boolean => /^[A-Z]/.test(name);
const isContext = (param: string): boolean => /(^|\s)context\.Context$/.test(param);

/** The body of the `{ … }` that opens at `open`, without the braces. */
function braceBody(text: string, open: number): string {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === "{") depth += 1;
    else if (text[i] === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(open + 1, i);
    }
  }
  return text.slice(open + 1);
}

export function extractGo(files: readonly SourceFile[]): Method[] {
  const methods: Method[] = [];
  for (const file of files) {
    // `interface{}` and `struct{}` would confuse brace matching; they are not API names.
    const text = stripNoise(file.text, "go").replace(/\b(interface|struct)\s*\{\s*\}/g, "any");
    for (const found of text.matchAll(METHOD)) {
      const [owner, name] = [found[1] ?? "", found[2] ?? ""];
      if (isExported(owner) && isExported(name)) methods.push({ owner, name, params: countParams(text, found.index + found[0].length - 1, isContext), file: file.path });
    }
    for (const found of text.matchAll(FUNC)) {
      const name = found[1] ?? "";
      if (isExported(name)) methods.push({ owner: "", name, params: countParams(text, found.index + found[0].length - 1, isContext), file: file.path });
    }
    for (const found of text.matchAll(INTERFACE)) {
      const owner = found[1] ?? "";
      for (const line of braceBody(text, found.index + found[0].length - 1).split("\n")) {
        const member = INTERFACE_METHOD.exec(line);
        if (member !== null) methods.push({ owner, name: member[1] ?? "", params: countParams(line, member[0].length - 1, isContext), file: file.path });
      }
    }
  }
  return methods;
}
