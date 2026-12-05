// Checks that every @quote still appears, word for word, on its @source page. Pages change; this keeps the citations in
// kits honest. It reaches the network, so it is a command you run by hand, not part of the deterministic build.

import type { Block } from "./block-parser.ts";

export type Fetcher = (url: string) => Promise<string>;

export interface SourceCheck {
  readonly block: string;
  readonly index: number;
  readonly url: string;
  readonly status: "found" | "missing" | "unreachable";
  readonly detail?: string;
}

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** The readable text of an HTML (or plain text) page, with whitespace collapsed the way quotes are written. */
export function pageText(html: string): string {
  return html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&([a-z]+);/gi, (entity, name: string) => ENTITIES[name.toLowerCase()] ?? entity)
    .replace(/[\s ]+/g, " ")
    .trim();
}

const normalize = (text: string): string => text.replace(/[\s ]+/g, " ").trim();

/** Looks every quote up on its source page (fragment removed); each page is fetched once. */
export async function verifySources(blocks: readonly Block[], fetcher: Fetcher): Promise<SourceCheck[]> {
  const pages = new Map<string, Promise<string>>();
  const results: SourceCheck[] = [];
  for (const block of blocks) {
    for (const source of block.sources) {
      const page = source.url.split("#")[0] ?? source.url;
      if (!pages.has(page)) pages.set(page, fetcher(page).then(pageText));
      let text: string;
      try {
        text = await (pages.get(page) ?? Promise.resolve(""));
      } catch (error: unknown) {
        results.push({ block: block.id, index: source.index, url: source.url, status: "unreachable", detail: error instanceof Error ? error.message : String(error) });
        continue;
      }
      for (const quote of block.quotes.filter((candidate) => candidate.index === source.index)) {
        results.push({ block: block.id, index: source.index, url: source.url, status: text.includes(normalize(quote.text)) ? "found" : "missing" });
      }
    }
  }
  return results;
}
