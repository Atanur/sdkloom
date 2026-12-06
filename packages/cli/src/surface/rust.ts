// Public surface of Rust sources: `pub fn` in inherent `impl` blocks of `pub` types (the type may be declared in
// another file), methods of `pub trait`s, and `pub fn` at module level. `pub(crate)` and friends are not public;
// methods of trait impls (`impl Trait for T`) are not listed. `self` receivers are not counted.
// Heuristic (see strip.ts and scan.ts). Imported by extract.ts.

import { OPAQUE, TRANSPARENT, countParams, scanDeclarations, type Scope } from "./scan.ts";
import { stripNoise } from "./strip.ts";
import type { Method, SourceFile } from "./types.ts";

const PUB_TYPE = /\bpub\s+(?:struct|enum|trait|type|union)\s+([A-Za-z_]\w*)/g;
const ATTRIBUTES = /^(?:#!?\[[^\]]*\]\s*)*/;
const FN = /^(pub\s+)?(?:(?:const|async|unsafe|extern(?:\s+"[^"]*")?)\s+)*fn\s+([A-Za-z_]\w*)/;
const RECEIVER = /^(?:&\s*(?:'\w+\s+)?(?:mut\s+)?|mut\s+)?self\b/;

/** Index of the "(" that opens the parameter list: after the name and any `<…>` generics. */
function paramsOpen(header: string, from: number): number {
  let depth = 0;
  for (let i = from; i < header.length; i += 1) {
    const c = header[i];
    if (c === "<") depth += 1;
    else if (c === ">" && header[i - 1] !== "-") depth -= 1;
    else if (c === "(" && depth === 0) return i;
  }
  return header.indexOf("(", from);
}

/** `impl<T> Name<T> where …` → "Name"; undefined for `impl Trait for Name`. */
function inherentImplType(header: string): string | undefined {
  let rest = header.replace(/^impl\b\s*/, "");
  if (rest.startsWith("<")) {
    let depth = 0;
    let end = 0;
    for (; end < rest.length; end += 1) {
      if (rest[end] === "<") depth += 1;
      else if (rest[end] === ">") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    rest = rest.slice(end + 1).trim();
  }
  const head = rest.split(/\bwhere\b/)[0] ?? "";
  if (/\bfor\b/.test(head)) return undefined;
  return /^(?:[\w:]*::)?([A-Za-z_]\w*)/.exec(head.replace(/^[&\s]+/, ""))?.[1];
}

export function extractRust(files: readonly SourceFile[]): Method[] {
  const texts = files.map((file) => ({ path: file.path, text: stripNoise(file.text, "rust") }));
  const pubTypes = new Set(texts.flatMap(({ text }) => [...text.matchAll(PUB_TYPE)].map((found) => found[1] ?? "")));
  const methods: Method[] = [];
  for (const { path, text } of texts) {
    scanDeclarations(text, (rawHeader, parent, opensBlock) => {
      const header = rawHeader.replace(ATTRIBUTES, "").trim();
      const fn = FN.exec(header);
      if (fn !== null) {
        const inType = parent?.kind === "type";
        const isPublic = inType ? fn[1] !== undefined || parent.implicitPublic : fn[1] !== undefined;
        if (isPublic && (!inType || parent.exposed)) {
          const params = countParams(header, paramsOpen(header, fn[0].length), (param) => RECEIVER.test(param));
          methods.push({ owner: inType ? parent.name : "", name: fn[2] ?? "", params, file: path });
        }
        return undefined;
      }
      if (!opensBlock || parent?.kind === "type") return undefined;
      if (/^(?:pub\s+)?mod\s+\w+$/.test(header)) return TRANSPARENT;
      if (/^impl\b/.test(header)) {
        const owner = inherentImplType(header);
        return owner !== undefined && pubTypes.has(owner) ? typeScope(owner, false) : OPAQUE;
      }
      const trait = /^(pub\s+)?(?:unsafe\s+)?trait\s+([A-Za-z_]\w*)/.exec(header);
      return trait === null ? undefined : typeScope(trait[2] ?? "", true, trait[1] !== undefined);
    });
  }
  return methods;
}

function typeScope(name: string, isTrait: boolean, exposed = true): Scope {
  return { kind: "type", name, implicitPublic: isTrait, exposed };
}
