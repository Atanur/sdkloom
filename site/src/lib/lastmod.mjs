// Sitemap <lastmod> from git, as sysbar does it: the day the files a page is built from were last committed, or today
// while one of them has changes that are not committed yet. The day comes from the repository history, so the same
// commit gives the same sitemap. Used by src/pages/sitemap.xml.ts.

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

/** site/: the build runs there. The sitemap endpoint is bundled, so this file's own location is not reliable. */
const SITE_DIR = process.cwd();
const PAGES = "src/pages";
const KIT_VERSION_FILES = ["typescript", "python", "java", "go", "rust", "csharp"].map((language) => `../kits/${language}/versions.json`);

/** Files (relative to site/) a page is built from, besides its own source. */
const SHARED = {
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
  const name = path.replace(/^\/|\/$/g, "");
  return [`${PAGES}/${name}.astro`, `${PAGES}/${name}/index.astro`, ...(SHARED[path] ?? [])];
}

function git(args) {
  return execFileSync("git", args, { cwd: SITE_DIR, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

function gitAvailable() {
  try {
    git(["rev-parse", "--git-dir"]);
    return true;
  } catch {
    return false;
  }
}

const HAS_GIT = gitAvailable();

/** Today as YYYY-MM-DD. */
const today = () => new Date().toISOString().slice(0, 10);

/** The day (YYYY-MM-DD) `files` were last committed, or today when one of them has uncommitted changes or no history. */
export function lastChanged(files) {
  const existing = files.filter((file) => existsSync(join(SITE_DIR, file)));
  if (!HAS_GIT || existing.length === 0) return today();
  try {
    git(["diff", "--quiet", "HEAD", "--", ...existing]);
  } catch {
    return today();
  }
  const day = git(["log", "-1", "--format=%cs", "--", ...existing]);
  return day === "" ? today() : day;
}
