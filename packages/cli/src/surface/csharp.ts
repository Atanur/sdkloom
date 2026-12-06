// Public surface of C# sources: `public` methods of public classes, structs, interfaces (all members) and
// nested public types, in block or file-scoped namespaces. Constructors, properties, operators, delegates and
// record primary-constructor members are not methods; a `CancellationToken` parameter is not counted.
// Heuristic (see strip.ts and scan.ts). Imported by extract.ts.

import { OPAQUE, TRANSPARENT, countParams, methodSignature, scanDeclarations, type Scope } from "./scan.ts";
import { stripNoise } from "./strip.ts";
import type { Method, SourceFile } from "./types.ts";

const TYPE = /^((?:(?:public|internal|protected|private|static|sealed|abstract|partial|readonly|unsafe|new|file)\s+)*)(class|interface|struct|record(?:\s+(?:class|struct))?|enum)\s+([A-Za-z_]\w*)/;
const NAMESPACE = /^namespace\s+[\w.]+$/;

function typeScope(header: string, parent: Scope | undefined): Scope | undefined {
  const found = TYPE.exec(header.replace(/\[[^\]]*\]/g, " ").trim());
  if (found === null) return undefined;
  const isPublic = /\bpublic\b/.test(found[1] ?? "") || parent?.implicitPublic === true;
  const exposed = isPublic && (parent === undefined || parent.kind === "transparent" || parent.exposed);
  return { kind: "type", name: found[3] ?? "", implicitPublic: found[2] === "interface", exposed };
}

export function extractCSharp(files: readonly SourceFile[]): Method[] {
  const methods: Method[] = [];
  for (const file of files) {
    scanDeclarations(stripNoise(file.text, "csharp"), (header, parent, opensBlock) => {
      if (parent?.kind === "type") {
        const nested = opensBlock ? typeScope(header, parent) : undefined;
        if (nested !== undefined) return nested;
        const signature = parent.exposed ? methodSignature(header) : undefined;
        if (signature !== undefined && (signature.modifiers.includes("public") || parent.implicitPublic)) {
          const params = countParams(header, signature.open, (param) => /\bCancellationToken\b/.test(param));
          methods.push({ owner: parent.name, name: signature.name, params, file: file.path });
        }
        return undefined;
      }
      if (opensBlock && NAMESPACE.test(header)) return TRANSPARENT;
      const scope = opensBlock ? typeScope(header, parent) : undefined;
      return scope === undefined || !scope.exposed ? OPAQUE : scope;
    });
  }
  return methods;
}
