// schema.org structured data shared by pages.

import { FAQ, type Faq, measured, REPO, SITE_URL, SUMMARY } from "./site";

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

export const software = {
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  name: "sdkloom",
  url: SITE_URL,
  description: SUMMARY,
  applicationCategory: "DeveloperApplication",
  applicationSubCategory: "SDK generator",
  operatingSystem: "macOS, Linux, Windows (Node.js 24)",
  license: "https://www.apache.org/licenses/LICENSE-2.0",
  isAccessibleForFree: true,
  offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
  softwareVersion: measured.sdkloomVersion,
  downloadUrl: NPM_CLI,
  author,
  publisher,
  sameAs: [REPO, NPM_CLI, NPM_CORE],
  keywords: "SDK generator, API client generator, OpenAPI SDK generator, TypeScript SDK, Python SDK, Java SDK, Go SDK, Rust SDK, C# SDK, multi-language SDK, zero dependencies",
};

export const sourceCode = {
  "@context": "https://schema.org",
  "@type": "SoftwareSourceCode",
  name: "sdkloom",
  codeRepository: REPO,
  programmingLanguage: ["TypeScript", "Python", "Java", "Go", "Rust", "C#"],
  license: "https://www.apache.org/licenses/LICENSE-2.0",
  description: SUMMARY,
  version: measured.sdkloomVersion,
  author,
  publisher,
};

export const website = {
  "@context": "https://schema.org",
  "@type": "WebSite",
  name: "sdkloom",
  url: SITE_URL,
};

export function faqPage(items: readonly Faq[] = FAQ): object {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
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
