// Public surface of Java sources: `public` methods of public classes, enums, records and interfaces (interface
// methods are public without the keyword), nested public types included. Constructors, fields and record
// accessors are not methods. Heuristic (see strip.ts and scan.ts). Imported by extract.ts.

import { OPAQUE, countParams, methodSignature, scanDeclarations, type Scope } from "./scan.ts";
import { stripNoise } from "./strip.ts";
import type { Method, SourceFile } from "./types.ts";

const TYPE = /^((?:(?:public|protected|private|static|final|abstract|sealed|non-sealed|strictfp)\s+)*)(class|interface|enum|record|@interface)\s+([A-Za-z_]\w*)/;
const ANNOTATION = /@[\w.]+\s*(?:\([^()]*\))?/g;

function typeScope(header: string, parent: Scope | undefined): Scope | undefined {
  const found = TYPE.exec(header.replace(ANNOTATION, " ").trim());
  if (found === null) return undefined;
  const isPublic = /\bpublic\b/.test(found[1] ?? "") || (parent?.implicitPublic === true && !/\b(private|protected)\b/.test(found[1] ?? ""));
  const exposed = isPublic && (parent === undefined || parent.exposed);
  return { kind: "type", name: found[3] ?? "", implicitPublic: found[2] === "interface" || found[2] === "@interface", exposed };
}

export function extractJava(files: readonly SourceFile[]): Method[] {
  const methods: Method[] = [];
  for (const file of files) {
    scanDeclarations(stripNoise(file.text, "java"), (header, parent, opensBlock) => {
      if (parent?.kind === "type") {
        const nested = opensBlock ? typeScope(header, parent) : undefined;
        if (nested !== undefined) return nested;
        const signature = parent.exposed ? methodSignature(header) : undefined;
        if (signature !== undefined && (signature.modifiers.includes("public") || (parent.implicitPublic && !signature.modifiers.includes("private")))) {
          methods.push({ owner: parent.name, name: signature.name, params: countParams(header, signature.open), file: file.path });
        }
        return undefined;
      }
      const scope = opensBlock ? typeScope(header, parent) : undefined;
      return scope === undefined || !scope.exposed ? OPAQUE : scope;
    });
  }
  return methods;
}
