# sdkloom website

The site at <https://sdkloom.atanur.dev>: an Astro project (React islands, Tailwind 4, shadcn/ui) with static output.
Its numbers are measured from the repository by `scripts/build-site.ts`, never typed in.

```sh
cd site
npm install
npm run build     # measures the repository, then builds into dist/
npm run preview
```

`npm run deploy` builds and runs `wrangler deploy`.

## Search Console and Bing Webmaster Tools

Both services ask you to prove you own the site. The build adds the meta tag to every page when an environment
variable is set; with the variable unset or empty, no tag is written. Tokens are never stored in the repository.

| Variable | Tag written | Where to get the value |
|---|---|---|
| `SDKLOOM_GOOGLE_SITE_VERIFICATION` | `<meta name="google-site-verification" content="…">` | Search Console, "HTML tag" verification: the `content` value |
| `SDKLOOM_BING_SITE_VERIFICATION` | `<meta name="msvalidate.01" content="…">` | Bing Webmaster Tools, "HTML Meta Tag" verification: the `content` value |

Set them for the build, then deploy:

```sh
SDKLOOM_GOOGLE_SITE_VERIFICATION=<token> SDKLOOM_BING_SITE_VERIFICATION=<token> npm run deploy
```

A value may contain only letters, digits, `-` and `_`; anything else is ignored. After deploying, press "Verify" in
the service, then submit `https://sdkloom.atanur.dev/sitemap.xml`.

## Sitemap

`/sitemap.xml` (`src/pages/sitemap.xml.ts`) is one urlset with every page, built the way sysbar builds its sitemap:
the pages come from the files in `src/pages` (dynamic routes expand to the languages and locales they are built for),
English first, then the translations. `lastmod` is the day the files a page is built from were last committed
(`src/lib/lastmod.mjs`), or today while one of them has uncommitted changes, so the same commit gives the same sitemap.
Build from a full clone: a shallow clone has too little history for the dates to be right. The old addresses
`/sitemap-index.xml` and `/sitemap-0.xml` redirect to it (`public/_redirects`).

## Translating a page

Home and Get started are translated through `src/i18n/<locale>.ts`. Every other page uses one folder per page:

| What | Where |
|---|---|
| Strings | `src/i18n/pages/<slug>/en.ts` (the source of truth; exports `messages` and `type Messages = typeof messages`) and `tr.ts`, `zh.ts`, `ja.ts`, `es.ts`, `pt-br.ts`, `de.ts` (each `export const messages: Messages = {…}`, importing the type from `./en`) |
| The page | `src/components/pages/<slug>.astro`, taking a `locale` prop; it reads `getPage<Messages>("<slug>", locale)` |
| English route | `src/pages/<path>.astro`, one line rendering the component with `locale="en"` |
| Other languages | `src/pages/[locale]/<path>.astro` with `getStaticPaths` over `TRANSLATED` (see `[locale]/start.astro`) |

`<slug>` is the English URL path joined with dashes (`slug.mjs`): `/openapi/` is `openapi`, `/languages/` is `languages`,
`/languages/go/` is `languages-lang`, `/languages/go/from-openapi/` is `languages-lang-from-openapi`.

Nothing is registered by hand. A folder with only `en.ts` is an English page. Adding all six translations makes the
page "translated": the build fails if only some languages are there or a translation's shape differs from English, and
then the footer and nav link to the translated page without the "EN" marker, every language gets hreflang tags, the
sitemap lists `/<locale>/<path>/` with its own `lastmod`, and `scripts/check-localized.ts` checks the new pages for
English words. Pass `alternates={alternatesFor("/<path>/")}` and `locale` to `Base`, as `components/pages/openapi.astro`
does. Code, commands, identifiers and numbers are not translated; numbers come from `data/measured.json`.

Links to other pages: use `linkTo(locale, "/path/")` from `@/i18n/pages`, which goes to the translated page when it
exists and to the English one otherwise. Home and Get started are translated through `src/i18n/<locale>.ts`, not this
registry, so link to them with `localizedPath(locale, "/start/")`. The "Step N" label of `components/Steps.astro` takes
a `label` prop. Numbers and versions that change (the sdkloom version, the count of tested runtimes) are placeholders
filled from `data/measured.json`, never typed into a message.
