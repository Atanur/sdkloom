// /sitemap.xml: one urlset with every page and the day its sources last changed, as sysbar's sitemap is. The page list
// comes from the files in src/pages, so a new page is listed without editing this file; dynamic routes expand to the
// languages and locales they are built for, and an unknown one stops the build.

import type { APIRoute } from "astro";
import { LANGUAGES, SITE_URL } from "@/lib/site";
import { LOCALES, LOCALE_META } from "@/i18n";
import { lastChanged, sourcesOf } from "@/lib/lastmod.mjs";

const PAGE_FILES = Object.keys(import.meta.glob("./**/*.astro"));

/** "./languages/[lang]/from-openapi.astro" → ["/languages/go/from-openapi/", …]; "./404.astro" → []. */
export function pathsOf(file: string): string[] {
  const route = file.replace(/^\.\//, "").replace(/\.astro$/, "").replace(/(^|\/)index$/, "");
  if (route === "404") return [];
  const expand = (pattern: string): string[] => {
    if (pattern.includes("[lang]")) return LANGUAGES.flatMap((language) => expand(pattern.replace("[lang]", language.slug)));
    if (pattern.includes("[locale]")) {
      return LOCALES.filter((locale) => LOCALE_META[locale].prefix !== "").flatMap((locale) => expand(pattern.replace("[locale]", LOCALE_META[locale].prefix)));
    }
    if (pattern.includes("[")) throw new Error(`sitemap: no values for the dynamic route ${file}`);
    return [pattern === "" ? "/" : `/${pattern}/`];
  };
  return expand(route);
}

/** English pages first (home, then by path), then the translated ones, like sysbar orders them. */
function ordered(paths: readonly string[]): string[] {
  const prefixes = new Set(LOCALES.map((locale) => LOCALE_META[locale].prefix).filter((prefix) => prefix !== ""));
  const translated = (path: string): boolean => prefixes.has(path.split("/")[1] ?? "");
  return [...new Set(paths)].sort((a, b) => Number(a !== "/") - Number(b !== "/") || Number(translated(a)) - Number(translated(b)) || a.localeCompare(b));
}

const escape = (text: string): string => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export const GET: APIRoute = () => {
  const rows = ordered(PAGE_FILES.flatMap(pathsOf)).map(
    (path) => `  <url>\n    <loc>${escape(new URL(path, SITE_URL).href)}</loc>\n    <lastmod>${lastChanged(sourcesOf(path))}</lastmod>\n  </url>`,
  );
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${rows.join("\n")}\n</urlset>\n`;
  return new Response(xml, { headers: { "content-type": "application/xml; charset=utf-8" } });
};
