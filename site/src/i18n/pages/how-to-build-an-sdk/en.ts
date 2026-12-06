// The /how-to-build-an-sdk/ page. English is the source of truth: the other languages (tr.ts, zh.ts, ja.ts, es.ts,
// pt-br.ts, de.ts in this folder) must have exactly this shape. Code, commands, identifiers and numbers are not
// translated. Imported by i18n/pages.ts (glob) and read by components/pages/how-to-build-an-sdk.astro through
// getPage(); no data schema beyond the shape below. The user asked for all pages in six languages ("Hepsi", "Altı dilde").

export const messages = {
  title: "How to build an SDK for your API",
  description: "A practical guide to building an SDK for your API: design the definition, add auth and retries, declare errors and pagination, test every language, version and publish, with sdkloom commands.",
  crumbHome: "Home",
  crumb: "How to build an SDK",
  kicker: "Guide",
  heading: "How to build an SDK for your API",
  lede: "Describe the API once, generate the SDK, add auth and retries as middleware, declare errors and pagination, test every language, version from the API changes, then publish. These eight steps use sdkloom, which generates SDKs for TypeScript, Python, Java, Go, Rust and C# with no third-party dependencies. It needs Node.js 24 or later.",
  installCta: "Install sdkloom",
  openapiCta: "Start from OpenAPI instead",
  stepsTitle: "Eight steps",
  stepLabel: "Step",
  terminalTitle: "terminal",
  insideOperation: "inside an operation",
  /** Comment lines inside the shell examples; they may be translated. */
  commentBuild: "generated/<language>/",
  commentDocker: "runtimes missing here, in Docker",
  commentVerify: "build --check, tests, version check, packaging",
  steps: [
    { title: "Design the definition", text: "List operations, models, errors and servers once. Start small with `init`, or import an OpenAPI document. Names you pick here become method names in every language, so choose them like a public API." },
    { title: "Write the definition", text: "Models, an auth middleware and operations, from the payments example. `t.decimal()` is for money, `t.datetime()` for RFC 3339 timestamps." },
    { title: "Add auth and retries", text: "Recipes copy ready-made middleware into your project as source you own: bearer, apiKeyHeader, basic, oauthClientCredentials, hmacSign, retry, idempotencyKey, userAgent. Middleware is written once and transpiled to every language." },
    { title: "Declare errors", text: "Map statuses to named, typed errors. Each language gets its own idiom: an exception class, a typed error you match with errors.As, or a Result error." },
    { title: "Add pagination", text: "Declare how the API pages and every SDK also gets an iterator over all items: `for await` in TypeScript, a generator in Python, a Pager in Go and so on. Styles: cursor, after, offset and Link header." },
    { title: "Test every language", text: "A scenario is a recorded request and response, run against every SDK on its oldest and newest supported runtime. Record one from the real API with `record`, run a fake API with `serve`, and check the definition against staging with `contract`." },
    { title: "Version with confidence", text: "`diff` lists API changes since the last tag, rated per language, and the bump each needs. `version` writes the next version, the CHANGELOG entry and a migration guide for breaking changes." },
    { title: "Publish", text: "Dry-run first: it writes an npm tarball, wheel, Maven bundle, Go module zip, .crate and .nupkg into dist/, each with a CycloneDX SBOM. Uploading needs your registry tokens; Go modules are published by pushing the tag." },
  ],
  faqTitle: "SDK building questions",
  faq: [
    { q: "How do I build an SDK for my API?", a: "Describe the API once (operations, models, errors, auth), generate the SDK, add the middleware your API needs for auth and retries, test it against scenarios, version it from the API changes and publish it. With sdkloom the description is a TypeScript file, `sdkloom build` generates the SDKs, `sdkloom test` tests them and `sdkloom publish` packages them." },
    { q: "Which languages should my SDK support first?", a: "The ones your users write. Start with one or two targets in sdkloom.config.ts and add the rest later; the same definition keeps generating every language you list, so adding one is a config line, not a rewrite." },
    { q: "Should I build the SDK by hand or generate it?", a: "Generate it if you will ship more than one language or change the API often: hand-written SDKs drift. Hand-write only behaviour no generator can express; in sdkloom a native file in custom/<language>/ replaces the transpiled middleware for that language." },
    { q: "How do I handle authentication in an SDK?", a: "As middleware that adds credentials to every request: bearer token, API key header, basic auth, OAuth 2.0 client credentials with a cached token, or HMAC signing. `sdkloom recipe add <name>` copies a tested one into your project. Mark secrets with `t.secret()` so they are masked in events and recorded scenarios." },
    { q: "How should an SDK version its releases?", a: "By the API surface your users call. `sdkloom diff` compares the current API with the last tag and rates each change per language, because one change can break one language and not another; `sdkloom version` then picks the bump and writes the changelog." },
  ],
  related: "Related",
  relatedStart: "Get started",
  relatedGenerate: "Generate an SDK from OpenAPI",
  relatedMigrate: "Migrate an existing SDK",
  relatedCompare: "Compare SDK generators",
  languagesTitle: "Languages",
  /** {name} is the language's name. */
  languageLink: "{name} SDK generator",
};

export type Messages = typeof messages;
