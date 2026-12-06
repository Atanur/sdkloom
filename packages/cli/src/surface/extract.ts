// One entry point for the six heuristic extractors. Imported by compare.ts and commands/compare.ts.

import type { Language } from "../kits.ts";
import { extractCSharp } from "./csharp.ts";
import { extractGo } from "./go.ts";
import { extractJava } from "./java.ts";
import { extractPython } from "./python.ts";
import { extractRust } from "./rust.ts";
import { extractTypeScript } from "./typescript.ts";
import type { Extractor, Method, SourceFile } from "./types.ts";

const EXTRACTORS: Readonly<Record<Language, Extractor>> = {
  typescript: extractTypeScript,
  python: extractPython,
  java: extractJava,
  go: extractGo,
  rust: extractRust,
  csharp: extractCSharp,
};

/** Public methods and functions found in the given sources, in file order. */
export function extractSurface(language: Language, files: readonly SourceFile[]): Method[] {
  return EXTRACTORS[language](files);
}
