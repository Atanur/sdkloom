// Every language sdkloom generates, in the order targets are built and shown.

import type { Language } from "../kits.ts";
import { csharpLanguage } from "./csharp.ts";
import { goLanguage } from "./go.ts";
import { java } from "./java.ts";
import { python } from "./python.ts";
import { rustLanguage } from "./rust.ts";
import type { LanguageModule } from "./types.ts";
import { typescript } from "./typescript.ts";

export const LANGUAGE_MODULES: readonly LanguageModule[] = [typescript, python, java, goLanguage, rustLanguage, csharpLanguage];

export function languageModule(language: Language): LanguageModule {
  const found = LANGUAGE_MODULES.find((candidate) => candidate.language === language);
  if (found === undefined) throw new Error(`internal: no module for ${language}`);
  return found;
}
