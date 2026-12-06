// @ts-check
import { defineConfig } from "astro/config";
import react from "@astrojs/react";
import sitemap from "@astrojs/sitemap";
import tailwindcss from "@tailwindcss/vite";

// The site is static: every page is plain HTML that search engines and assistants can read without JavaScript.
export default defineConfig({
  site: "https://sdkloom.atanur.dev",
  trailingSlash: "always",
  integrations: [react(), sitemap({ filter: (page) => !page.includes("/404") })],
  vite: { plugins: [tailwindcss()] },
});
