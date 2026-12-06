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
