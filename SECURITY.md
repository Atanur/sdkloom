# Security Policy

## Reporting a vulnerability

Please do **not** open a public issue, discussion or pull request for security problems.

Report vulnerabilities privately through GitHub private vulnerability reporting: open the repository's **Security** tab
and choose **Report a vulnerability** (or go straight to
[the advisory form](https://github.com/Atanur/sdkloom/security/advisories/new)). Include the affected version, steps to
reproduce, the smallest definition or command that shows the problem, and the impact you expect.

### What to expect

| Step | Target |
|---|---|
| We acknowledge your report | within 3 working days |
| We assess it (confirmed or not, severity, affected versions) | within 7 days |
| A fix, or a mitigation plan with a date, for high and critical issues | within 30 days |

We work with you on a coordinated disclosure: the advisory is published once a fixed version is available (or the
agreed date has passed), and you are credited in it unless you prefer not to be. If we decide a report is not a
vulnerability, we say why.

### CVE process

Advisories are handled with GitHub Security Advisories. When a vulnerability is confirmed, we request a CVE identifier
through the advisory, and the CVE is published together with the fixed release. The fix and the advisory are listed in
[CHANGELOG.md](CHANGELOG.md).

## Scope

In scope:

- the sdkloom toolchain (this repository): the `sdkloom` command and its packages;
- the npm packages `sdkloom` and `@sdkloom/core`;
- code that sdkloom generates into SDKs, including kit blocks (the runtime code copied into every SDK) and transpiled
  middleware and logic.

Out of scope: the website in [site/](site/), unless it serves malicious content to visitors; vulnerabilities in an SDK
that someone generated from their own definition and that come from that definition (report those to its author);
vulnerabilities in third-party toolchains such as Node.js, Python or a JDK.

## What sdkloom accesses

This is what the code does today; if you find it doing more, that is a bug to report.

**Files.** sdkloom reads the project directory (config, definition, scenarios, tests, `custom/`, recipes). It writes
`generated/<language>/`, `api.json` and `sdkloom.lock.json` (`build`), `dist/` (`publish`), the files named by `init`,
`recipe add`, `import openapi`, `record` and `version` (the config, `CHANGELOG.md` and `migrations/`), and temporary
directories while testing. `sdkloom diff` runs `git` to read earlier versions of files.

**It runs your code.** `sdkloom` loads `sdkloom.config.ts` and the definition by importing them, and `sdkloom test`
and `record` run generated SDKs, your tests and your middleware, using the toolchains it finds (Node.js, Python, a JDK,
Go, cargo, dotnet). Treat a project you did not write like any other code you run.

**Network.** sdkloom makes network requests only here:

- `sdkloom publish --yes` uploads packages to the registries (npm, PyPI, Maven Central, crates.io, NuGet) with the
  tokens you set in environment variables; `publish --dry-run` uploads nothing;
- `sdkloom record` and `sdkloom contract` call an API: the `--base-url` you give, or, for `record`, the server named
  in the definition when you give none;
- `sdkloom kit sources --verify` fetches the documentation pages that kit blocks cite;
- `sdkloom test --container` uses a local container engine (Docker), which pulls an official language image from its
  registry when it is not present. The container runs that image by digest (the digest the tag resolved to when the
  image was pulled, so a tag that moves later cannot change what runs), with `--network=none`, all Linux capabilities
  dropped, `no-new-privileges`, as the invoking user where the platform has one. It mounts only the project and this
  run's own temporary directory read-write, and sdkloom's own files (harness scripts, kits) read-only.

`sdkloom serve` and the test harnesses listen only on `127.0.0.1`. `sdkloom import openapi` reads a local file and
fetches nothing. `sdkloom test` runs offline: Go with `GOPROXY=off`, cargo `--offline`, NuGet with its sources cleared.

**No telemetry.** sdkloom has no telemetry, no analytics and no update checks, and the generated SDKs contact only the
API you configured. (sdkloom sets `DOTNET_CLI_TELEMETRY_OPTOUT` for the `dotnet` commands it runs.)

### Passing credentials to `record` and `contract`

Client settings (an API key, a bearer token) never need to appear on the command line. `--config <json>` is visible in
shell history and in the process list (`ps`), so use one of the quieter sources instead:

- `--config-file ./staging.json` reads the settings from a file kept out of version control;
- `--config-file -` reads them from standard input, e.g. `pass show staging | sdkloom record getPet --config-file -`;
- the `SDKLOOM_CONFIG` environment variable holds the same JSON, and is used when neither flag is given.

Give one source at most (`--config` with `--config-file` is an error). A malformed value is reported by source name only;
its text, which may hold a credential, is never echoed.

### What `sdkloom record` saves

A recorded scenario is often committed, so `record` writes it safe by default. Values of `t.secret` config fields are
replaced by `recorded-secret` everywhere. On top of that, unless you opt in:

- request and response headers that carry credentials (`authorization`, `proxy-authorization`, `x-api-key`, anything
  named like a token, secret, password or session) are dropped, except one that holds a known `t.secret` value, which is
  masked. This is what removes an OAuth bearer token fetched by a middleware such as `oauthClientCredentials`;
- `cookie` and `set-cookie` headers are dropped;
- in JSON (the response body, the expected result, the request body and `--args`), every string under a credential field
  (`access_token`, `refresh_token`, `id_token`, `client_secret`, `password`, `api_key`, ...) or a personal-data field
  (`email`, `phone`, `address`, `first_name`, `last_name`, `birth_date`, `ssn`, `iban`, ...) is replaced by `[redacted]`
  (an email by `redacted@example.com`), and so is any JWT, `Bearer ...`, `sk_live_...`, `ghp_...`, email address or
  national-id-shaped string, whatever its field is called. Numbers and booleans are left alone so the SDK still decodes the
  body, and the scenario still replays;
- credential and personal-data query parameters in the request path are redacted.

`record` prints what it redacted (names only, never values) before it writes the file, and warns that free text, ids and
URL paths are saved as they are: a bare `name` field, a customer id or an address inside a longer sentence are not
recognised, so read the scenario before you commit it.

You choose otherwise per run:

```sh
sdkloom record getPet --keep tokens            # keep tokens (headers, fields, token-shaped values); also cookies, pii, or all
sdkloom record getPet --keep authorization,email   # keep single headers or fields by name
sdkloom record getPet --redact nickname,x-tenant   # redact more names; it wins over --keep
```

`--keep` is the opt-in: it saves what it names exactly as the API sent it, and `record` warns when you use it. It never
un-masks a `t.secret` config value.

## Supply chain

- **No runtime dependencies.** sdkloom and the SDKs it generates have zero third-party runtime dependencies: the
  `sdkloom` npm package depends only on `@sdkloom/core`, which is ours, and each SDK uses its language's standard library.
  The TypeScript compiler is the only dev dependency of this repository.
- **Cited kit blocks.** Every kit block names a primary source from an allow-list and quotes it. `sdkloom kit check`
  enforces that a source, a quote and a test exist; `sdkloom kit sources --verify` fetches the pages and checks every
  quote word for word.
- **SBOM.** `sdkloom publish` writes a CycloneDX SBOM next to every package it builds.
- **Release builds.** The npm packages are built by `scripts/pack-npm.ts` from the tagged release commit, after
  `npm run verify` passed ([how a release is made](CONTRIBUTING.md#releasing-sdkloom)).
- **The website** in [site/](site/) is a separate project with its own dependencies; the toolchain and the generated SDKs
  do not use it.

## Supported versions

Security fixes follow the version policy in [SUPPORT.md](SUPPORT.md#versions-and-support):

| Version | Security fixes |
|---|---|
| Latest minor release (0.x) | Yes |
| Older 0.x releases | No: upgrade to the latest minor |
| After 1.0: latest minor, and the previous minor for 6 months | Yes |

Before 1.0 there are no long-term-support branches; after 1.0, fixes for the previous minor ship as patch releases from a `release/x.y` branch.

## For SDK authors

`sdkloom init` writes a `SECURITY.md` template into your project (an existing one is kept): private reporting through
your repository's Security tab and a table of supported versions. Replace the placeholder repository name and
versions, and enable private vulnerability reporting in your repository's settings.
