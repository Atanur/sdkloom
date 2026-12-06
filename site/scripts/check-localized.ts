// Build-time check: a localized page must not show English prose. It reads the built HTML of the translated home and
// Get started pages and looks for common English words in text nodes, the title, meta descriptions and JSON-LD,
// ignoring anything inside lang="en", code, pre, svg, script and style. A simple heuristic, not a language detector.
//
//   node scripts/check-localized.ts      run after `astro build`; exits 1 and lists page + word on a hit

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const DIST = join(import.meta.dirname, "..", "dist");
const LOCALES = ["tr", "zh", "ja", "es", "pt-br", "de"];

/** Every built page under /<locale>/, as "start/" or "languages/go/": the pages are found, not listed, so a newly translated page is checked at once. */
export function localizedPages(root: string): string[] {
  const walk = (dir: string, prefix: string): string[] =>
    readdirSync(dir).flatMap((entry) => {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) return walk(path, `${prefix}${entry}/`);
      return entry === "index.html" ? [prefix] : [];
    });
  return walk(root, "");
}
/** English words that no page in the six languages uses as its own word. */
const ENGLISH = /\b(the|and|with|from|your|you|that|this|which|when|each|every|into|only|before|after|have|been|will|are|not|can|for)\b/i;
/** A file name, path or version such as scenarios/0002-payment-not-found.json: one token, not prose. */
const IDENTIFIER = /^\S*[./_@\d-]\S*$/;
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr", "path", "circle", "rect"]);
const SKIPPED = new Set(["script", "style", "svg", "pre", "code", "noscript", "kbd", "samp"]);

interface Hit { readonly where: string; readonly word: string; readonly text: string }

/** Visible text and aria-label/title/alt values outside lang="en" subtrees and code-like elements. */
export function visibleText(html: string): string[] {
  const body = html.replace(/<head[\s\S]*?<\/head>/i, "").replace(/<!--[\s\S]*?-->/g, "");
  const out: string[] = [];
  const stack: { tag: string; skip: boolean }[] = [];
  let skipDepth = 0;
  for (const match of body.matchAll(/<(\/?)([a-zA-Z][\w-]*)([^>]*?)(\/?)>|([^<]+)/g)) {
    const [, closing, name, attrs = "", selfClosing, text] = match;
    if (text !== undefined) {
      if (skipDepth === 0 && text.trim() !== "") out.push(text.replace(/&[#\w]+;/g, " ").trim());
      continue;
    }
    const tag = (name ?? "").toLowerCase();
    if (closing === "/") {
      const top = stack.pop();
      if (top?.skip) skipDepth -= 1;
      continue;
    }
    if (VOID.has(tag) || selfClosing === "/") continue;
    const skip = SKIPPED.has(tag) || /\blang="en"/.test(attrs) || /\btranslate="no"/.test(attrs);
    if (skipDepth === 0 && !skip) for (const attribute of attrs.matchAll(/\b(?:aria-label|title|alt)="([^"]*)"/g)) out.push(attribute[1] ?? "");
    stack.push({ tag, skip });
    if (skip) skipDepth += 1;
  }
  return out;
}

/** The title, the descriptions and the JSON-LD "description"/"name" strings of a page. */
export function metaText(html: string): string[] {
  const out: string[] = [];
  const title = html.match(/<title>([\s\S]*?)<\/title>/i)?.[1];
  if (title !== undefined) out.push(title);
  for (const match of html.matchAll(/<meta\s+(?:name|property)="(?:description|og:title|og:description|twitter:title|twitter:description)"\s+content="([^"]*)"/gi)) out.push(match[1] ?? "");
  for (const match of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/gi)) {
    const walk = (value: unknown, key: string, inEnglish: boolean): void => {
      if (typeof value === "string") {
        if (!inEnglish && (key === "description" || key === "name" || key === "headline" || key === "text")) out.push(value);
      } else if (Array.isArray(value)) value.forEach((item) => walk(item, key, inEnglish));
      else if (typeof value === "object" && value !== null) {
        const record = value as Record<string, unknown>;
        const english = inEnglish || (typeof record.inLanguage === "string" && record.inLanguage.startsWith("en"));
        for (const [k, v] of Object.entries(record)) walk(v, k, english);
      }
    };
    walk(JSON.parse(match[1] ?? "null"), "", false);
  }
  return out.map((text) => text.replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&#39;/g, "'"));
}

if (import.meta.main) {
  const hits: Hit[] = [];
  let checked = 0;
  for (const locale of LOCALES) {
    const pages = localizedPages(join(DIST, locale));
    if (!pages.includes("") || !pages.includes("start/")) {
      console.error(`check-localized: /${locale}/ lacks its home page or Get started`);
      process.exitCode = 1;
    }
    for (const page of pages) {
      checked += 1;
      const html = readFileSync(join(DIST, locale, page, "index.html"), "utf8");
      const where = `/${locale}/${page}`;
      for (const text of [...visibleText(html), ...metaText(html)]) {
        if (IDENTIFIER.test(text)) continue;
        const word = text.match(ENGLISH)?.[1];
        if (word !== undefined) hits.push({ where, word, text: text.slice(0, 90) });
      }
    }
  }
  for (const hit of hits) console.error(`check-localized: ${hit.where} shows the English word "${hit.word}": ${hit.text}`);
  if (hits.length > 0) process.exitCode = 1;
  else if (process.exitCode !== 1) console.log(`check-localized: ${checked} localized pages have no visible English words`);
}
