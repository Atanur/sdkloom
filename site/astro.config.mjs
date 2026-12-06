// @ts-check
import { defineConfig } from "astro/config";
import react from "@astrojs/react";
import sitemap from "@astrojs/sitemap";
import tailwindcss from "@tailwindcss/vite";
import { withLastmod } from "./src/lib/lastmod.mjs";

// The site is static: every page is plain HTML that search engines and assistants can read without JavaScript.
// Sitemap lastmod is the git commit date of each page's source files (see src/lib/lastmod.mjs).
export default defineConfig({
  site: "https://sdkloom.atanur.dev",
  trailingSlash: "always",
  integrations: [react(), sitemap({ filter: (page) => !page.includes("/404"), serialize: withLastmod })],
  vite: { plugins: [tailwindcss()] },
});
