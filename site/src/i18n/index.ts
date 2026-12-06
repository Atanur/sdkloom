// Locales, their metadata and the helpers pages use to read messages. English is the default and has no URL prefix.

import { en, type Messages } from "./en";
import { de } from "./de";
import { es } from "./es";
import { ja } from "./ja";
import { ptBr } from "./pt-br";
import { tr } from "./tr";
import { zh } from "./zh";

export type { Messages };

export const LOCALES = ["en", "tr", "zh", "ja", "es", "pt-br", "de"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "en";

interface LocaleMeta {
  /** The language's own name, shown in the language menu. */
  readonly label: string;
  /** BCP 47 tag for <html lang>, hreflang and JSON-LD inLanguage. */
  readonly lang: string;
  /** Open Graph locale. */
  readonly og: string;
  /** Locale for number formatting. */
  readonly numbers: string;
  /** URL prefix, empty for the default language. */
  readonly prefix: string;
}

export const LOCALE_META: Record<Locale, LocaleMeta> = {
  en: { label: "English", lang: "en", og: "en_US", numbers: "en-US", prefix: "" },
  tr: { label: "Türkçe", lang: "tr", og: "tr_TR", numbers: "tr-TR", prefix: "tr" },
  zh: { label: "简体中文", lang: "zh-Hans", og: "zh_CN", numbers: "zh-CN", prefix: "zh" },
  ja: { label: "日本語", lang: "ja", og: "ja_JP", numbers: "ja-JP", prefix: "ja" },
  es: { label: "Español", lang: "es", og: "es_ES", numbers: "es-ES", prefix: "es" },
  "pt-br": { label: "Português (Brasil)", lang: "pt-BR", og: "pt_BR", numbers: "pt-BR", prefix: "pt-br" },
  de: { label: "Deutsch", lang: "de", og: "de_DE", numbers: "de-DE", prefix: "de" },
};

/** The locales other than English: the ones that get a URL prefix. */
export const TRANSLATED = LOCALES.filter((locale) => locale !== DEFAULT_LOCALE);

const ALL: Record<Locale, Messages> = { en, tr, zh, ja, es, "pt-br": ptBr, de };

/** Fails the build when a translation has a key English does not have, lacks one it has, or has a list of another length. */
export function assertSameShape(reference: unknown, candidate: unknown, path: string, locale: string): void {
  if (typeof reference === "string") {
    if (typeof candidate !== "string" || candidate === "") throw new Error(`i18n ${locale}: ${path} must be a non-empty string`);
    const wanted = [...reference.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort().join(",");
    const got = [...candidate.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort().join(",");
    if (wanted !== got) throw new Error(`i18n ${locale}: ${path} has placeholders {${got}}, English has {${wanted}}`);
    return;
  }
  if (Array.isArray(reference)) {
    if (!Array.isArray(candidate) || candidate.length !== reference.length) throw new Error(`i18n ${locale}: ${path} must be a list of ${reference.length}`);
    reference.forEach((item, index) => assertSameShape(item, candidate[index], `${path}[${index}]`, locale));
    return;
  }
  if (typeof reference === "object" && reference !== null) {
    if (typeof candidate !== "object" || candidate === null) throw new Error(`i18n ${locale}: ${path} must be an object`);
    const have = Object.keys(candidate).sort().join(",");
    const want = Object.keys(reference).sort().join(",");
    if (have !== want) throw new Error(`i18n ${locale}: ${path} keys differ from English (${have} vs ${want})`);
    for (const key of Object.keys(reference)) assertSameShape((reference as Record<string, unknown>)[key], (candidate as Record<string, unknown>)[key], `${path}.${key}`, locale);
  }
}
for (const locale of TRANSLATED) assertSameShape(en, ALL[locale], "", locale);

export function getMessages(locale: Locale): Messages {
  return ALL[locale];
}

export function isLocale(value: string): value is Locale {
  return (LOCALES as readonly string[]).includes(value);
}

/** The URL of an English path in a language: "/start/" becomes "/tr/start/". */
export function localizedPath(locale: Locale, path: string): string {
  const prefix = LOCALE_META[locale].prefix;
  return prefix === "" ? path : `/${prefix}${path}`;
}

/** Fills {name} placeholders. */
export function fmt(template: string, values: Readonly<Record<string, string | number>>): string {
  return template.replace(/\{(\w+)\}/g, (whole, key: string) => (key in values ? String(values[key]) : whole));
}

/** A number grouped the way the language writes it. */
export function num(value: number, locale: Locale): string {
  return value.toLocaleString(LOCALE_META[locale].numbers);
}
