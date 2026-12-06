// The name of a page's folder under src/i18n/pages and of its component under src/components/pages, from its English
// URL path. Plain JavaScript because the sitemap's lastmod (src/lib/lastmod.mjs) uses it too.
//
//   /openapi/                          openapi
//   /languages/                        languages
//   /languages/go/                     languages-lang
//   /languages/go/from-openapi/        languages-lang-from-openapi

/** @param {string} path an English path with the slashes: "/openapi/" */
export function slugOfPath(path) {
  const segments = path.split("/").filter((segment) => segment !== "");
  if (segments[0] === "languages" && segments.length >= 2) return ["languages", "lang", ...segments.slice(2)].join("-");
  return segments.join("-");
}
