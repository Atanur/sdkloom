// Markdown helpers for the README every generator writes, and the extractor that finds its code examples again so
// verification can compile them.

import { splitLines } from "./code-writer.ts";

/** One line of table cell text: line breaks become spaces and pipes are escaped. */
export function markdownCell(text: string): string {
  return splitLines(text).join(" ").replaceAll("|", "\\|").trim();
}

/** A Markdown table, ready to be written line by line. */
export function markdownTable(headers: readonly string[], rows: readonly (readonly string[])[]): string[] {
  return [`| ${headers.join(" | ")} |`, `|${headers.map(() => "---").join("|")}|`, ...rows.map((row) => `| ${row.map(markdownCell).join(" | ")} |`)];
}

/** A fenced code block of a README. */
export interface ReadmeExample {
  /** The info string after the opening fence, e.g. "go". */
  readonly language: string;
  readonly code: string;
  /** Zero-based position among the blocks with the same language. */
  readonly index: number;
}

const OPENING = /^```([A-Za-z0-9_+#-]+)\s*$/;

/**
 * The fenced code blocks of a README written in one of the given languages, in order. Every block a generator writes
 * in its own language is a complete program, so verification compiles each one on its own.
 */
export function readmeExamples(markdown: string, languages: readonly string[]): ReadmeExample[] {
  const found: ReadmeExample[] = [];
  const counts = new Map<string, number>();
  let open: { language: string; lines: string[] } | undefined;
  for (const line of splitLines(markdown)) {
    if (open === undefined) {
      const language = OPENING.exec(line)?.[1];
      if (language !== undefined) open = { language, lines: [] };
      continue;
    }
    if (line.trimEnd() !== "```") {
      open.lines.push(line);
      continue;
    }
    if (languages.includes(open.language)) {
      const index = counts.get(open.language) ?? 0;
      counts.set(open.language, index + 1);
      found.push({ language: open.language, code: `${open.lines.join("\n")}\n`, index });
    }
    open = undefined;
  }
  return found;
}
