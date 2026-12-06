// CHANGELOG.md from the repository, parsed at build time into a small tree the changelog page renders. Only what
// `sdkloom version` writes is understood: release headings, paragraphs, lists, fenced code, code spans, bold and links.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { blob } from "./site";

export type Inline =
  | { readonly kind: "text" | "code" | "strong"; readonly text: string }
  | { readonly kind: "link"; readonly text: string; readonly href: string };

export type Block =
  | { readonly kind: "paragraph"; readonly inline: readonly Inline[] }
  | { readonly kind: "heading"; readonly inline: readonly Inline[] }
  | { readonly kind: "list"; readonly items: readonly (readonly Inline[])[] }
  | { readonly kind: "code"; readonly text: string };

export interface Release {
  readonly version: string;
  readonly date: string | undefined;
  readonly id: string;
  readonly blocks: readonly Block[];
}

const TOKEN = /`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*/g;

/** Relative links in the changelog point into the repository. */
const resolveHref = (href: string): string => (/^(https?:|mailto:|#)/.test(href) ? href : blob(href.replace(/^\.?\//, "")));

export function parseInline(text: string): Inline[] {
  const parts: Inline[] = [];
  let last = 0;
  for (const match of text.matchAll(TOKEN)) {
    const start = match.index ?? 0;
    if (start > last) parts.push({ kind: "text", text: text.slice(last, start) });
    if (match[1] !== undefined) parts.push({ kind: "code", text: match[1] });
    else if (match[2] !== undefined && match[3] !== undefined) parts.push({ kind: "link", text: match[2], href: resolveHref(match[3]) });
    else parts.push({ kind: "strong", text: match[4] ?? "" });
    last = start + match[0].length;
  }
  if (last < text.length) parts.push({ kind: "text", text: text.slice(last) });
  return parts;
}

function parseBlocks(lines: readonly string[]): Block[] {
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  let items: string[] | undefined;
  const flush = (): void => {
    if (paragraph.length > 0) blocks.push({ kind: "paragraph", inline: parseInline(paragraph.join(" ")) });
    if (items !== undefined) blocks.push({ kind: "list", items: items.map(parseInline) });
    paragraph = [];
    items = undefined;
  };
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (line.startsWith("```")) {
      flush();
      const code: string[] = [];
      index += 1;
      while (index < lines.length && !(lines[index] ?? "").startsWith("```")) {
        code.push(lines[index] ?? "");
        index += 1;
      }
      blocks.push({ kind: "code", text: code.join("\n") });
    } else if (/^#{3,6} /.test(line)) {
      flush();
      blocks.push({ kind: "heading", inline: parseInline(line.replace(/^#+ /, "")) });
    } else if (/^[-*] /.test(line)) {
      if (paragraph.length > 0) flush();
      items = [...(items ?? []), line.slice(2).trim()];
    } else if (line.trim() === "") {
      flush();
    } else if (items !== undefined && /^\s+\S/.test(line)) {
      items = [...items.slice(0, -1), `${items[items.length - 1] ?? ""} ${line.trim()}`];
    } else {
      if (items !== undefined) flush();
      paragraph.push(line.trim());
    }
  }
  flush();
  return blocks;
}

/** Releases in the order of the file (newest first). */
export function parseChangelog(text: string): Release[] {
  const releases: Release[] = [];
  let current: { version: string; date: string | undefined; lines: string[] } | undefined;
  const close = (): void => {
    if (current !== undefined) releases.push({ version: current.version, date: current.date, id: `v${current.version.replace(/[^\w.-]/g, "-")}`, blocks: parseBlocks(current.lines) });
  };
  for (const line of text.split("\n")) {
    const heading = line.match(/^## \[?([^\]\s(]+)\]?(?:\s*\(([^)]*)\))?/);
    if (heading !== null) {
      close();
      current = { version: heading[1] ?? "", date: heading[2], lines: [] };
    } else if (current !== undefined) {
      current.lines.push(line);
    }
  }
  close();
  return releases;
}

/** The repository root: the site is built from site/. */
export function loadChangelog(): Release[] {
  return parseChangelog(readFileSync(join(process.cwd(), "..", "CHANGELOG.md"), "utf8"));
}
