// Code samples are highlighted at build time; pages ship no highlighter.

import { codeToHtml } from "shiki";

export type Lang = "ts" | "python" | "java" | "go" | "rust" | "csharp" | "json" | "sh" | "text";

export function highlight(code: string, lang: Lang): Promise<string> {
  return codeToHtml(code, { lang, themes: { light: "github-light", dark: "github-dark" }, defaultColor: "light" });
}

export const SHIKI_LANG: Readonly<Record<string, Lang>> = { typescript: "ts", python: "python", java: "java", go: "go", rust: "rust", csharp: "csharp" };
