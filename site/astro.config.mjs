// @ts-check
import { defineConfig } from "astro/config";
import react from "@astrojs/react";
import sitemap from "@astrojs/sitemap";
import tailwindcss from "@tailwindcss/vite";
import { withLastmod } from "./src/lib/lastmod.mjs";

// The site is static: every page is plain HTML that search engines and assistants can read without JavaScript.
// Sitemap lastmod is the git commit date of each page's source files (see src/lib/lastmod.mjs).
// English lives at the root; the translated pages (home and Get started) live under /<locale>/. The locale list is
// repeated in src/i18n/index.ts (LOCALES, LOCALE_META.lang); the sitemap maps each URL prefix to its hreflang.
const locales = ["en", "tr", "zh", "ja", "es", "pt-br", "de"];

export default defineConfig({
  site: "https://sdkloom.atanur.dev",
  trailingSlash: "always",
  i18n: { defaultLocale: "en", locales, routing: { prefixDefaultLocale: false } },
  integrations: [
    react(),
    sitemap({
      filter: (page) => !page.includes("/404"),
      serialize: withLastmod,
      i18n: { defaultLocale: "en", locales: { en: "en", tr: "tr", zh: "zh-Hans", ja: "ja", es: "es", "pt-br": "pt-BR", de: "de" } },
    }),
  ],
  vite: { plugins: [tailwindcss()] },
});
