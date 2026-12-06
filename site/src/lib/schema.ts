// schema.org structured data shared by pages.

import { type Faq, measured, REPO, SITE_URL } from "./site";
import { LOCALE_META, type Locale, getMessages } from "../i18n";

const LICENSE = "https://www.apache.org/licenses/LICENSE-2.0";
const NPM_CLI = "https://www.npmjs.com/package/sdkloom";
const NPM_CORE = "https://www.npmjs.com/package/@sdkloom/core";

/** The maintainer. No contact details are published here. */
export const author = {
  "@type": "Person",
  name: "Atanur",
  url: "https://github.com/Atanur",
  sameAs: ["https://github.com/Atanur"],
};

export const publisher = {
  "@type": "Organization",
  name: "sdkloom",
  url: SITE_URL,
  sameAs: [REPO, NPM_CLI, NPM_CORE],
};

export function software(locale: Locale = "en"): object {
  return {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "sdkloom",
    url: SITE_URL,
    description: getMessages(locale).summary,
    inLanguage: LOCALE_META[locale].lang,
    applicationCategory: "DeveloperApplication",
    applicationSubCategory: "SDK generator",
    operatingSystem: "macOS, Linux, Windows (Node.js 24)",
    license: LICENSE,
    isAccessibleForFree: true,
    offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
    softwareVersion: measured.sdkloomVersion,
    downloadUrl: NPM_CLI,
    author,
    publisher,
    sameAs: [REPO, NPM_CLI, NPM_CORE],
    keywords: "SDK generator, API client generator, OpenAPI SDK generator, TypeScript SDK, Python SDK, Java SDK, Go SDK, Rust SDK, C# SDK, multi-language SDK, zero dependencies",
  };
}

export function sourceCode(locale: Locale = "en"): object {
  return {
    "@context": "https://schema.org",
    "@type": "SoftwareSourceCode",
    name: "sdkloom",
    codeRepository: REPO,
    programmingLanguage: ["TypeScript", "Python", "Java", "Go", "Rust", "C#"],
    license: LICENSE,
    description: getMessages(locale).summary,
    inLanguage: LOCALE_META[locale].lang,
    version: measured.sdkloomVersion,
    author,
    publisher,
  };
}

export function website(locale: Locale = "en"): object {
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: "sdkloom",
    url: SITE_URL,
    inLanguage: LOCALE_META[locale].lang,
  };
}

/** The page itself, in its language. */
export function webPage(locale: Locale, path: string, name: string, description: string): object {
  return {
    "@context": "https://schema.org",
    "@type": "WebPage",
    url: new URL(path, SITE_URL).href,
    name,
    description,
    inLanguage: LOCALE_META[locale].lang,
    isPartOf: { "@type": "WebSite", name: "sdkloom", url: SITE_URL },
  };
}

export function faqPage(items: readonly Faq[], locale: Locale = "en"): object {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    inLanguage: LOCALE_META[locale].lang,
    mainEntity: items.map((item) => ({ "@type": "Question", name: item.q, acceptedAnswer: { "@type": "Answer", text: item.a } })),
  };
}

export function breadcrumbs(items: readonly (readonly [string, string])[]): object {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map(([name, path], index) => ({ "@type": "ListItem", position: index + 1, name, item: new URL(path, SITE_URL).href })),
  };
}
