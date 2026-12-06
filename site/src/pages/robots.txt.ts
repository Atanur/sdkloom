import type { APIRoute } from "astro";
import { SITE_URL } from "@/lib/site";

// Search engines and AI assistants are welcome: the point of the site is to be found and quoted.
const AGENTS = ["*", "GPTBot", "OAI-SearchBot", "ChatGPT-User", "ClaudeBot", "Claude-User", "Claude-SearchBot", "PerplexityBot", "Google-Extended", "Applebot-Extended", "CCBot"];

export const GET: APIRoute = () =>
  new Response(`${AGENTS.map((agent) => `User-agent: ${agent}\nAllow: /\n`).join("\n")}\nSitemap: ${SITE_URL}/sitemap-index.xml\n`, { headers: { "content-type": "text/plain; charset=utf-8" } });
