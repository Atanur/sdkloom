// @ts-check
import { defineConfig } from "astro/config";
import react from "@astrojs/react";
import tailwindcss from "@tailwindcss/vite";

// The site is static: every page is plain HTML that search engines and assistants can read without JavaScript.
// The sitemap is src/pages/sitemap.xml.ts: one /sitemap.xml with each page's last-changed day from git.
// English lives at the root; the translated pages (home and Get started) live under /<locale>/. The locale list is
// repeated in src/i18n/index.ts (LOCALES, LOCALE_META); each page links its translations with hreflang.
const locales = ["en", "tr", "zh", "ja", "es", "pt-br", "de"];

export default defineConfig({
  site: "https://sdkloom.atanur.dev",
  trailingSlash: "always",
  i18n: { defaultLocale: "en", locales, routing: { prefixDefaultLocale: false } },
  integrations: [react()],
  vite: { plugins: [tailwindcss()] },
});
