// Per-page translations. A page's strings live in src/i18n/pages/<slug>/<locale>.ts, each exporting `messages`; en.ts is
// the source of truth and its type is the shape every translation must have (slug.mjs says how a path names its folder).
// A page that has only en.ts is not translated yet. A page with any other language must have all six: the build fails
// otherwise, and when a translation has a different shape from English. Nothing is registered by hand: adding the
// folder is enough for the footer, the language menu, hreflang, the sitemap and the English-words check to pick it up.

import { DEFAULT_LOCALE, LOCALES, TRANSLATED, assertSameShape, localizedPath, type Locale } from "./index";
import { slugOfPath } from "./slug.mjs";

const modules = import.meta.glob("./pages/*/*.ts", { eager: true }) as Record<string, { messages?: unknown }>;

const pages = new Map<string, Partial<Record<Locale, unknown>>>();
for (const [file, module] of Object.entries(modules)) {
  const match = /^\.\/pages\/([^/]+)\/([^/]+)\.ts$/.exec(file);
  const locale = match?.[2];
  if (match === null || locale === undefined || !(LOCALES as readonly string[]).includes(locale)) continue;
  if (module.messages === undefined) throw new Error(`i18n pages: ${file} must export \`messages\``);
  pages.set(match[1] ?? "", { ...pages.get(match[1] ?? ""), [locale]: module.messages });
}
for (const [slug, byLocale] of pages) {
  if (byLocale[DEFAULT_LOCALE] === undefined) throw new Error(`i18n pages: ${slug} has translations but no en.ts`);
  const present = TRANSLATED.filter((locale) => byLocale[locale] !== undefined);
  if (present.length === 0) continue;
  const missing = TRANSLATED.filter((locale) => byLocale[locale] === undefined);
  if (missing.length > 0) throw new Error(`i18n pages: ${slug} is translated into ${present.join(", ")} but not into ${missing.join(", ")}`);
  for (const locale of TRANSLATED) assertSameShape(byLocale[DEFAULT_LOCALE], byLocale[locale], slug, locale);
}

/** The messages of a page in a language; the page's own `Messages` type (from its en.ts) says what they are. */
export function getPage<T>(slug: string, locale: Locale): T {
  const messages = pages.get(slug)?.[locale];
  if (messages === undefined) throw new Error(`i18n pages: ${slug} has no ${locale} messages (src/i18n/pages/${slug}/${locale}.ts)`);
  return messages as T;
}

/** Whether the page at an English path exists in every language (all six translations are there). */
export function isTranslated(path: string): boolean {
  const byLocale = pages.get(slugOfPath(path));
  return byLocale !== undefined && TRANSLATED.every((locale) => byLocale[locale] !== undefined);
}

/** A link to a page in the reader's language when it exists in that language, else to the English page. */
export function linkTo(locale: Locale, path: string): string {
  return isTranslated(path) ? localizedPath(locale, path) : path;
}

/** The URL of an English page path in every language, for hreflang and the language menu. Use it on translated pages. */
export function alternatesFor(path: string): Record<Locale, string> {
  return Object.fromEntries(LOCALES.map((locale) => [locale, localizedPath(locale, path)])) as Record<Locale, string>;
}
