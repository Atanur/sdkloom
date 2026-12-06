// Sitemap <lastmod> from git: the commit date of the files a page is built from. Plain JavaScript because
// astro.config.mjs imports it. The date comes from the repository history, not the clock, so the output is the same
// for the same commit.

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SITE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PAGES = "src/pages";
const KIT_VERSION_FILES = ["typescript", "python", "java", "go", "rust", "csharp"].map((language) => `../kits/${language}/versions.json`);

/** Files (relative to site/) a page is built from, besides its own source. */
const SHARED = {
  "/": ["src/data/measured.json"],
  "/compatibility/": [...KIT_VERSION_FILES, "../skills/migrate-to-sdkloom/references/feature-map.md", "src/data/measured.json"],
  "/changelog/": ["../CHANGELOG.md", "src/lib/changelog.ts"],
  "/openapi/": ["src/lib/openapi.ts"],
  "/generate-sdk-from-openapi/": ["src/lib/openapi.ts"],
};

/** Locale prefixes of the translated pages (home and Get started); English has none. See src/i18n/index.ts. */
const LOCALES = ["tr", "zh", "ja", "es", "pt-br", "de"];

/** The source files of the page at `path` ("/start/", "/tr/start/", "/languages/go/from-openapi/"). */
export function sourcesOf(path) {
  // Home and Get started are one component each, filled with the strings of their language.
  const translated = path.match(/^\/(?:([a-z]{2}(?:-[a-z]{2})?)\/)?(start\/)?$/);
  if (translated !== null && (translated[1] === undefined || LOCALES.includes(translated[1]))) {
    const locale = translated[1] ?? "en";
    const page = translated[2] === undefined ? "src/components/HomePage.astro" : "src/components/StartPage.astro";
    return [page, `src/i18n/${locale}.ts`, "src/data/measured.json"];
  }
  const language = path.match(/^\/languages\/[^/]+\/(from-openapi\/)?$/);
  if (language !== null) return [language[1] === undefined ? `${PAGES}/languages/[lang].astro` : `${PAGES}/languages/[lang]/from-openapi.astro`, "src/lib/site.ts"];
  const name = path === "/" ? "index" : path.replace(/^\/|\/$/g, "");
  return [`${PAGES}/${name}.astro`, `${PAGES}/${name}/index.astro`, ...(SHARED[path] ?? [])];
}

function gitAvailable() {
  try {
    execFileSync("git", ["rev-parse", "--git-dir"], { cwd: SITE_DIR, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

const HAS_GIT = gitAvailable();

/** The author-independent commit date (ISO 8601) of the newest commit touching any of `files`, or undefined. */
export function commitDate(files) {
  const existing = files.filter((file) => existsSync(join(SITE_DIR, file)));
  if (existing.length === 0) return undefined;
  const out = execFileSync("git", ["log", "-1", "--format=%cI", "--", ...existing], { cwd: SITE_DIR, encoding: "utf8" }).trim();
  return out === "" ? undefined : out;
}

/**
 * A sitemap `serialize` hook: sets lastmod from git. Without git the build date is used; with git, a page whose files
 * have no history yet (uncommitted) gets no lastmod rather than a date that changes on every build.
 */
export function withLastmod(item) {
  const path = new URL(item.url).pathname;
  const date = HAS_GIT ? commitDate(sourcesOf(path)) : new Date().toISOString();
  return date === undefined ? item : { ...item, lastmod: date };
}
