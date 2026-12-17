<p align="center">
  <a href="https://sdkloom.atanur.dev">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://sdkloom.atanur.dev/brand/wordmark-animated-dark.svg">
      <img alt="sdkloom" src="https://sdkloom.atanur.dev/brand/wordmark-animated-light.svg" height="64">
    </picture>
  </a>
</p>

<p align="center"><b>Write your API SDK once in TypeScript. Generate zero-dependency SDKs for TypeScript, Python, Java, Go, Rust and C#, and prove they behave the same.</b></p>

<p align="center">
  <a href="https://www.npmjs.com/package/sdkloom"><img alt="npm version" src="https://img.shields.io/npm/v/sdkloom.svg"></a>
  <a href="https://www.npmjs.com/package/sdkloom"><img alt="npm downloads" src="https://img.shields.io/npm/dm/sdkloom.svg"></a>
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-blue.svg"></a>
  <a href="https://sdkloom.atanur.dev"><img alt="Website" src="https://img.shields.io/badge/website-sdkloom.atanur.dev-3d4fd6.svg"></a>
  <img alt="SDKs: TypeScript, Python, Java, Go, Rust, C#" src="https://img.shields.io/badge/SDKs-TypeScript%20%7C%20Python%20%7C%20Java%20%7C%20Go%20%7C%20Rust%20%7C%20C%23-555.svg">
  <img alt="Runtime dependencies: 0 (Rust https needs the adapter, which is your application's dependency)" src="https://img.shields.io/badge/runtime%20dependencies-0%20(Rust%20https%3A%20adapter)-success.svg">
</p>

<p align="center">
  <img alt="sdkloom test --container on examples/payments: 27 scenarios pass on 14 runtimes and the async clients, 486 checks, 0 failed" src=".github/assets/test-matrix.png" width="100%">
  <br><sub>The real output of <code>sdkloom test --container</code> on <a href="examples/payments">examples/payments</a>: one scenario suite, every language, oldest and newest runtime, plus the opt-in async clients.</sub>
</p>

sdkloom is an open-source SDK generator (API client generator) for teams that ship SDKs in more than one language.
You describe an HTTP API, its auth and its client-side logic once in TypeScript, or import an OpenAPI 3.0/3.1
document, and sdkloom:

- **generates idiomatic SDKs** for TypeScript, Python, Java, Go, Rust and C#, each using only its standard library (Rust speaks plain HTTP; for https, `sdkloom adapter rust ureq` adds a TLS transport to your project, see below);
- **transpiles your client logic** (auth, OAuth, request signing, retries, business rules) to every language and checks
  that all six compute the same results;
- **runs one test suite against every SDK** on the runtimes each kit declares (oldest and newest for most; C# is tested with .NET 8 and 10);
- **rates breaking changes per language** and picks the next version;
- **packages** for npm, PyPI, Maven Central, Go modules, crates.io and NuGet, with an SBOM.

It is a command-line tool that runs on your machine (Node.js 24); there is no account or hosted service.
Website: **[sdkloom.atanur.dev](https://sdkloom.atanur.dev)** · per-language pages:
[TypeScript](https://sdkloom.atanur.dev/languages/typescript/) ·
[Python](https://sdkloom.atanur.dev/languages/python/) ·
[Java](https://sdkloom.atanur.dev/languages/java/) ·
[Go](https://sdkloom.atanur.dev/languages/go/) ·
[Rust](https://sdkloom.atanur.dev/languages/rust/) ·
[C#](https://sdkloom.atanur.dev/languages/csharp/) ·
[OpenAPI](https://sdkloom.atanur.dev/openapi/) ·
[compared with other generators](https://sdkloom.atanur.dev/compare/)

**Support:** questions in [GitHub Discussions](https://github.com/Atanur/sdkloom/discussions); supported runtimes, end-of-life policy, versioning and where to report problems in [SUPPORT.md](SUPPORT.md).

**Status:** pre-release. TypeScript (Node 18+), Python (3.8+), Java (11+), Go (1.18+), Rust (1.70+) and C# (netstandard2.1; .NET 8+; built and tested with the .NET 8 and 10 SDKs) SDKs are generated, tested, versioned and packaged for npm, PyPI, Maven Central, Go modules, crates.io and NuGet, with opt-in packages for Python 2.7 and Java 8.

## Get started

sdkloom is on npm and needs Node.js 24 or later. Run it without installing:

```sh
npx sdkloom init                      # a small sample project
npx sdkloom try openapi.json          # first, see what sdkloom makes of your OpenAPI document (changes nothing)
npx sdkloom import openapi openapi.json   # or start from your OpenAPI document
npx sdkloom build && npx sdkloom test
```

Or add it to the project with your package manager (`@sdkloom/core` gives your editor the types for `sdk/index.ts`):

```sh
npm install --save-dev sdkloom @sdkloom/core    # then: npx sdkloom …
pnpm add --save-dev sdkloom @sdkloom/core       # then: pnpm exec sdkloom …
yarn add --dev sdkloom @sdkloom/core            # then: yarn sdkloom …
bun add --dev sdkloom @sdkloom/core             # then: bunx sdkloom … (runs with Node.js)
```

Step by step: [sdkloom.atanur.dev/start](https://sdkloom.atanur.dev/start/).

Moving an SDK you already ship? Give your coding agent the
[migrate-to-sdkloom skill](skills/migrate-to-sdkloom/SKILL.md). In Claude Code:

```text
/plugin install sdkloom --marketplace Atanur/sdkloom
```

## What it is

sdkloom is an open-source toolchain for SDK authors:

- **Define once** — describe endpoints, types and auth, and write custom client-side logic, in TypeScript using `@sdkloom/core`.
- **Generate idiomatic SDKs** — TypeScript, Python, Java, Go, Rust and C#, each using only its standard library (Rust: plain HTTP only, an https adapter is one command away).
- **Test everywhere** — write tests once; sdkloom runs them against every generated SDK and reports a cross-language conformance matrix.
- **Version safely** — API-surface diffs drive semver bumps, with language-aware breaking-change detection.
- **Ship** — package, sign (Maven Central), and publish to npm, PyPI, Maven Central, crates.io and NuGet (and tag-ready Go modules) from one command.

## Quick look

```ts
// sdkloom.config.ts
export default defineConfig({
  name: "payments",
  version: "0.1.0",
  source: "sdk/index.ts",
  targets: {
    typescript: { package: "@example/payments" },
    python: { package: "example-payments", module: "payments" },
    java: { package: "com.example.payments" },
    go: { module: "example.com/payments" },
    rust: { crate: "example-payments" },
    csharp: { package: "Example.Payments" },
  },
});
```

```sh
sdkloom init --targets typescript,python,java,go,rust,csharp   # config with those targets, placeholder package names and a publish block
sdkloom init --targets go,rust --empty   # --empty: definition and config only, no sample scenario or test
                       # every init also writes a SECURITY.md template for your SDK (kept if you already have one)
sdkloom build          # generated/<language>/ + sdkloom.lock.json + api.json
sdkloom build --check  # fails if anything was edited by hand or is out of date
                       # .sdkloomignore (project root, patterns start with the outDir; or inside an outDir, patterns relative to it)
                       # lists your own files there: a build carries them over and --check does not count them as edits
                       # (gitignore-style: *, **, ?, dir/, !pattern). Generated C# classes are partial, the Java client is extensible
                       # (protected constructor), so custom code lives beside them. --json prints build, doctor and verify as one document.
sdkloom --cwd apis/billing build --config billing.config.ts   # --cwd: another directory; --config: another config file; -v / --version
sdkloom test           # scenarios and schema round-trips in every language, your tests in every language, API coverage
sdkloom serve          # a fake API with example data for every operation, for any SDK or team
sdkloom recipe add retry   # ready-made middleware (retry, timing, bearer, basic, apiKeyHeader, oauthClientCredentials, oauthRefreshToken, hmacSign, idempotencyKey, userAgent, apiVersionHeader)
sdkloom record getPet --args '{"id":"p1"}' --config-file ./staging.json   # one real call saved as a scenario, secrets masked
                       # credentials: --config-file (or "-" for stdin) or the SDKLOOM_CONFIG variable; --config <json> shows up in shell history and `ps`
                       # tokens, cookies and personal data are redacted too, so the scenario is safe to commit;
                       # --keep tokens,cookies,pii,all (or a header/field name) saves them as they are, --redact <names> adds more
sdkloom contract --base-url https://staging.example.com/v1 --config-file - --args '{"getPet":{"id":"p1"}}'  # settings from stdin
                       # every read operation against a real API: answers must fit the definition; extra fields are listed;
                       # add --strict in CI: it exits 1 when any read operation was skipped (no --args for it)
sdkloom contract --base-url https://sandbox.example.com/v1 --config-file ./sandbox.json \
  --args '{"createPet":{"body":{"name":"Rex"}},"deletePet":{"id":"p1"}}' --allow-write createPet,deletePet
                       # read-only by default: POST, PUT, PATCH and DELETE never run unless named in --allow-write, in the order
                       # named, with the path/query arguments and "body" from --args. They really write: use a sandbox or a
                       # disposable account. A bad name or missing --args stops the run before anything is sent. Writes are
                       # checked like reads (the answer must decode, extra answer fields are listed) plus the request: the body
                       # the SDK sent must not carry fields the definition lacks nor leave out fields it requires
sdkloom compare python ../old-sdk-py   # public methods of an existing SDK vs the generated one: missing, renamed, new; --strict exits 1 on missing
sdkloom try openapi.json              # import, build and test an OpenAPI document in a temporary workspace; --json for scripts
sdkloom import openapi openapi.json   # start a definition (sdk/index.ts) from an OpenAPI 3.0/3.1 document
sdkloom import openapi openapi.json --overlay sdk/openapi.overlay.json --force --strict   # re-import keeping your overlay; fail on lossy constructs
sdkloom contract --openapi openapi.json --base-url https://staging.example.com/v1          # drift check: the live API against the document
```

Releasing:

```sh
sdkloom diff [--behavior]  # API changes since the last tag, per language, and the version they need
sdkloom diff --fail-on major --json   # CI gate: exit 1 on a breaking change, print the report for scripts (--sarif for code scanners)
sdkloom diff --baseline dist/api.json # compare with an api.json file instead of a git ref
sdkloom version            # next version, CHANGELOG entry, migrations/<version>.md for breaking changes
sdkloom test --gate sdkloom.gate.json --json   # hold the run to the release-gate policy: zero skips, every runtime version; JSON report
sdkloom policy check       # hold the project to the organization policy (sdkloom.policy.json): licenses, naming, runtime baselines, API versioning, provenance, approvals
sdkloom policy check --ci --json --out policy-report.json   # CI: enforce SBOMs and release approvals too; print and save the audit report
sdkloom verify             # build --check, tests, version check, packaging — everything before a release (the gate, if sdkloom.gate.json exists; the organization policy, if there is one)
sdkloom publish --dry-run  # dist/: npm tarball, wheel, Maven bundle, Go module zip, .crate, .nupkg, each with a CycloneDX SBOM
sdkloom publish --yes      # upload (NPM_TOKEN, PYPI_TOKEN, MAVEN_CENTRAL_TOKEN, SDKLOOM_GPG_KEY, CARGO_REGISTRY_TOKEN, NUGET_API_KEY)
sdkloom diff --sdk pets    # in a workspace root (sdkloom.workspace.json), build/test/verify/diff/publish run for every SDK; --sdk picks some
sdkloom publish --yes --target python   # only one language (or variant, e.g. python-py27); repeat --target or use a comma list for more
```

`publish --yes` checks everything first (metadata, a token per registry, signatures) and uploads nothing unless every
target that still has to be uploaded is ready. Registries never accept a version twice, so a release that fails
half-way (npm accepted it, PyPI did not) is finished, not redone: `publish` records each registry's answer in
`dist/publish-state.json`, a target recorded as published to the same registry is skipped, and a failed run ends by
printing the exact command that retries only what failed, e.g. `sdkloom publish --yes --target python`. If you uploaded
a target by other means, leave it out with `--target`. Delete `dist/publish-state.json` only if nothing of that
release is on a registry.

A change can break one language and not another: reordering path parameters breaks Python and Java (positional) but
not TypeScript (named); making a response field required breaks Java (its accessor stops returning `Optional`); an
optional field added to a request model breaks Rust (struct literals name every field); an operation's first query
parameter breaks compiled C# callers. `sdkloom diff` reports each change per language, and a release only needs the
bump of the languages the SDK has. Go modules are published by pushing the tag, so `publish` says what to push.

In CI, `sdkloom diff --fail-on <major|minor|patch>` exits 1 when the changes need that release or a larger one (a
failed `--behavior` check counts as breaking). `--json` prints the baseline, the needed bump per language and every
change as one document; `--sarif` prints the same changes as a SARIF 2.1.0 log. Progress goes to stderr, so stdout
is only the report.

`sdkloom test` runs every scenario on the versions each kit lists (oldest and newest for most; C# is tested with .NET 8
and 10), using the toolchains it finds on the machine: interpreters, JDKs, `~/sdk/go1.18*`, rustup toolchains, the SDKs
of a `dotnet` installation (or the ones named by `SDKLOOM_PYTHON_3_8`, `SDKLOOM_JAVA_HOME_11`, `SDKLOOM_GO_1_18`, `SDKLOOM_CARGO_1_70`, …). Nothing is
downloaded: Go runs with `GOPROXY=off`, cargo `--offline`, NuGet with its sources cleared. `--container` runs the
versions that are missing in their official images (`python:2.7-slim`, `eclipse-temurin:8-jdk`, `golang:1.18`,
`rust:1.70`, `mcr.microsoft.com/dotnet/sdk:8.0`, …); `--strict` fails when a version did not run or a TypeScript test
could not be transpiled for a language. Every skipped test is listed at the end with the rule it breaks.

```text
                    typescript@18  typescript@24  python@3.8  python@3.15  python-py27@2.7  java@11  java@21  java-jdk8@8  go@1.18  go@1.26  rust@1.70  rust@1.99  csharp@8  csharp@10
0001-create-payment ✓              ✓              ✓           ✓            ✓                ✓        ✓        ✓            ✓        ✓        ✓          ✓          ✓         ✓
0002-payment-not-…  ✓              ✓              ✓           ✓            ✓                ✓        ✓        ✓            ✓        ✓        ✓          ✓          ✓         ✓
4 cases · 56 passed · 0 failed · 0 n/a · 0 not run
```

### Workspaces: a portfolio of SDKs

A team that maintains several APIs keeps one SDK project per API (each with its own `sdkloom.config.ts`, `sdk/`,
`tests/`, `scenarios/`, `api.json` and `dist/`) under one root, and lists them in `sdkloom.workspace.json`
(or `sdkloom.workspace.ts` with `export default defineWorkspace({ ... })` from `@sdkloom/core`):

```json
{
  "defaults": {
    "targets": { "typescript": { "package": "@acme/{name}" }, "python": { "package": "acme-{name}" } },
    "publish": { "license": "Apache-2.0", "homepage": "https://acme.example", "authors": ["Acme"] },
    "gate": "policy/release-gate.json"
  },
  "sdks": {
    "pets":   { "root": "sdks/pets" },
    "orders": { "root": "sdks/orders", "targets": { "python": null }, "publish": { "license": "MIT" } },
    "billing": { "root": "sdks/billing", "version": "3.0.0", "source": "api/index.ts" }
  }
}
```

In the workspace root `sdkloom build`, `test`, `verify`, `diff` and `publish` run for every SDK, one after the other,
exactly as they would inside that SDK's directory. `--sdk pets` (repeatable, or `--sdk pets,orders`) runs just those.
Every line an SDK prints starts with `[<sdk>]`, and a failing SDK never stops the others: the run ends with a `✓`/`✗`
line per SDK, repeats each failure's error lines (they name the target or runtime, e.g. `[orders] python@3.12: …`) and
exits 1 if anything failed. `--json`, `--sarif` and `--baseline` describe one SDK, so they need `--sdk <name>` (or a
workspace of one SDK) and then print nothing else. `publish --yes` checks and uploads each SDK on its own; the command
that retries a half-released SDK names it: `sdkloom publish --yes --sdk pets --target python`.

**Defaults** are the settings every SDK inherits: `targets` (the target matrix), `publish` (package metadata), `source`,
`tests`, `scenarios` and `gate` (an organization policy in the `sdkloom.gate.json` format: the runtime versions every
target must pass on and the zero-skips rule; a path relative to the workspace root). In a string, `{name}` becomes the
SDK's name in `sdks`, so one default names every package. Settings layer, lowest first: `defaults`, the SDK's entry in
the manifest, the SDK's own `sdkloom.config.ts`. Objects merge key by key, strings, numbers and lists replace, and
`null` removes an inherited value (`"python": null` leaves the target out of that SDK). An entry may also set `version`
and `source`, so a config file can be as small as `{ name }`; `sdkloom version` rewrites the version in the SDK's own
`sdkloom.config.ts`, so keep a version there if you want that command to bump it. Paths in settings are relative to the
SDK's directory, except `gate`, which is relative to the file that names it. A shared `gate` is enforced as written: an
SDK that lacks a target the policy lists fails `verify`, so give that SDK an entry-level `gate` of its own.
An organization `sdkloom.policy.json` kept at the workspace root applies to every SDK without being named: `policy check`
and `verify` look for it in the project and its parent directories.

The layers apply wherever a config is read, so `cd sdks/pets && sdkloom build` and `sdkloom build --sdk pets` from the
root build the same thing. Each SDK needs a directory of its own; a manifest whose SDKs share or nest directories, or
that has an unknown setting, is refused before anything runs. Because versions are independent, `diff`, `verify` and
`sdkloom version` compare an SDK with the git tag `<sdk>/v<version>` (for example `pets/v1.2.0`), then `v<version>`,
then HEAD; the whole portfolio can live in one repository.

`sdkloom workspace check` (in the workspace root) validates the portfolio as a whole without building anything to
disk: every SDK's kind (`api`, `logic-only` or `models-only`), version, operations, logic functions and package names,
and the problems only visible across SDKs, such as a directory without a project, a definition that does not load, or
two SDKs publishing the same package name in one language. `--json` prints the same document for scripts.

### Logic-only packages

Not every package talks to an API. Shared pricing rules, formatting or validation can ship as a package of pure
functions and models in every language, written once and transpiled like logic in an API SDK. `sdkloom init
--logic-only` starts one: a definition with `operations: {}`, two `logic()` functions, a model listed in `types` (models
no operation uses are exported when listed there) and a scenario that checks a function's result in every language.
Such a definition needs no `servers`; the generated packages still contain the (unused) client type, pointed at
`https://logic-only.invalid`, a reserved name that never resolves. `docs coverage`, `workspace check` and the agent
guidance report the package as `logic-only`.

### Documentation and coding agents

`sdkloom docs coverage` shows how well the generated packages document themselves, per language: the share of
operations, models, model fields, errors, logic functions and webhooks with a doc comment (generators carry the same
docs into every language), whether each README has install guidance and a compiled first-call example, which
operations and logic functions the README examples show, and whether agent guidance is generated. `--json` prints it
for scripts and `--min 80` fails below 80% documented.

With `docs: { agents: true }` in `sdkloom.config.ts`, every package also gets `AGENTS.md` (install command, first-call
pointers, the API in that language's names with one-line docs, errors and the rules a coding agent should follow) and
`llms.txt` (a summary with links). Both are generated from the definition, recorded in `sdkloom.lock.json` and checked
by `build --check`, so they never drift from the code. sdkloom's own author workflows are skills in
[skills/](skills): starting from OpenAPI, adding an operation, preparing a release, and migrating an existing SDK.
`sdkloom mcp` serves the stable, read-mostly commands (`build --check`, `docs coverage`, `release check`, `doctor`,
`diff`, `workspace check`, …) as Model Context Protocol tools over stdio, from the machine-readable list `sdkloom
contracts --json` prints; nothing it exposes publishes or calls a real API.

### Release gate

By default a missing runtime, a skipped test or a test the transpiler could not translate leaves the run green. To make
a release stricter, commit a policy next to `sdkloom.config.ts`. It names every target and runtime version a release must
run on, so the matrix is reviewed like any other change:

```json
{
  "version": 1,
  "targets": { "typescript": ["18", "24"], "python": ["3.8", "3.15"], "java": ["11", "21"] },
  "require": { "scenarios": true, "authorTests": true, "zeroSkips": true }
}
```

`sdkloom test --gate sdkloom.gate.json` (and `sdkloom verify`, when the file exists) fails when a required target or
runtime version is missing or not installed, a scenario or schema round-trip did not pass on any required version (and
on its async client), a target has no author tests or they fail, an author test is skipped or unsupported, or the
policy and the project disagree (a configured target or tested version the policy leaves out, or a required one the
project does not have). An unknown key or version, or a missing file, is an error, never a looser gate. `--json` prints
one stable document on stdout (the run's own output goes to stderr):

```json
{ "schemaVersion": 1, "policyVersion": 1, "ok": false,
  "counts": { "passed": 23, "failed": 0, "skipped": 0, "unsupported": 1, "not installed": 2 },
  "entries": [ { "kind": "runtime", "target": "python", "runtime": "python@3.8", "status": "not installed" } ],
  "violations": [ "runtime python python@3.8: not installed" ] }
```

Every entry has one status: `passed`, `failed`, `not installed` (the version is not here, and no container ran it),
`unsupported` (the policy requires something the project or kit does not have, or the transpiler rejected a test's syntax
with an `SL-` diagnostic) or `skipped` (it could have run but has no result). This repository's own gate is
`npm run verify`: the kit tests run with `--strict`, and each example carries its policy in `examples/<name>/sdkloom.gate.json`.

### Release readiness, CI and recovery

`sdkloom release check` says whether the current version can be released, without building a package or contacting a
registry, and exits 1 on a blocker. Every check has a stable id (`--json` prints them for scripts) and a fix:

| Check | Blocks when |
|---|---|
| `version.semver` | the version is not `MAJOR.MINOR.PATCH` |
| `metadata.*` | `publish.license` is missing, or any of license, repository, homepage and authors when a Maven target exists |
| `build.reproducible` | the generated files differ from a fresh build |
| `publish.partial` | some registries accepted this version and others did not (see below) |

It warns about a missing `CHANGELOG.md` entry, release-gate policy, registry token (`NPM_TOKEN`, `PYPI_TOKEN`,
`MAVEN_CENTRAL_TOKEN`, `CARGO_REGISTRY_TOKEN`, `NUGET_API_KEY`) or `SDKLOOM_GPG_KEY`, and lists the evidence: each
package's name, version and locked output hash, the SBOM `publish` writes, and what each registry already accepted.
`sdkloom verify` prints the same blockers as advice (its own steps decide), and `verify --json` includes the report.

**Provenance is reported, never implied.** For each target the report says what the registry can verify and what this
release will actually carry: `attested` (the CI job attested the `dist/` artifacts with its OIDC identity), `signed`
(Maven artifacts signed with `SDKLOOM_GPG_KEY`), `checksum-log` (Go: the module hash is logged in sum.golang.org) or
`none`. sdkloom uploads through each registry's HTTP API and does not attach npm provenance or PEP 740 attestations
itself; a local run has no CI identity, so it reports `none` and says why.

`sdkloom ci github [--provenance]` writes `.github/workflows/sdkloom-release.yml`: on a `v*` tag (`<sdk>/v*` in a
workspace) it sets up the configured languages' toolchains, runs `verify`, `release check`, `publish --dry-run` and
`publish --yes` with the pinned sdkloom version, reads registry tokens from repository secrets by name, and keeps
`dist/publish-state.json` as a build artifact. `--provenance` adds `id-token: write` and attests `dist/*/*` with
`actions/attest-build-provenance`. The file is yours: sdkloom is only the command the job runs, `--check` compares it
with what sdkloom would write, and an edited file is never replaced without `--force`.

**When a release fails half-way.** A published version is immutable on every registry, so a release that some
registries accepted is finished, never restarted under a new version:

1. `sdkloom release check` reports `publish.partial` with the registries that accepted the version, those that failed
   (with the registry's answer) or were never tried, and the command that uploads exactly those:
   `sdkloom publish --yes --target python` (`--sdk <name>` in a workspace).
2. Fix the cause (a token, a missing metadata field, a name the registry refused) and run that command. `publish` reads
   `dist/publish-state.json` and skips every target already on its registry, so running it again is always safe.
3. Run `release check` again: when every registry has the version, the blocker is gone. Push the tag last if it is not
   pushed yet (Go modules are published by the tag).

Keep `dist/publish-state.json` (the generated workflow uploads it): without it, `publish` cannot tell an accepted upload
from one that never happened, and the registry's refusal of a duplicate version is the only guard.

Older versions are never dropped; they are separate packages the author opts into, with the same API and version:

```ts
python: { package: "example-payments", variants: { py27: {} } },   // example-payments-py27: no annotations or dataclasses
java: { package: "com.example.payments", variants: { jdk8: {} } },  // payments-jdk8: HttpURLConnection instead of java.net.http
```

`sdkloom variants <language>` lists what a kit offers. `sdkloom doctor` shows, for every package, the runtimes found for
its versions and what is known about them (end of life, TLS requirements), with sources; it only informs. The TypeScript
SDK uses web-standard APIs only, and `sdkloom test` says so (or lists the Node.js-only calls a custom middleware adds).

Every generated SDK uses only its language's standard library and ships typed mocks, a fake clock and example values
for your tests. The Rust crate speaks plain HTTP over `std::net`, which has no TLS, so it cannot call an `https://` server
(the default server of `sdkloom init` and most real APIs) on its own. `sdkloom adapter rust ureq` (or `reqwest`) writes
a small crate into `adapters/rust-ureq/` with a `Transport` on that HTTP library; pass it as `Options::transport`. The
SDK stays dependency-free: ureq or reqwest, and the adapter, are dependencies of your application and need Rust 1.85.
To use another TLS library, implement `Transport` yourself. The C# SDK is one `netstandard2.1` library for .NET 8 and later with async methods that take a `CancellationToken`; the matrix builds it with the .NET 8 and 10 SDKs.

Python and Rust SDKs can opt in to an async client with `async: true` on the target (`python: { package: "...", async: true }`):
`Async<Name>Client` with `async def` methods and `async for` pagination and event streams, and `AsyncClient` returning futures
any executor can await. The standard library has no asynchronous HTTP, so each call runs the blocking client on a thread
(asyncio's executor; a `std::thread` in Rust) without blocking the event loop; the SDK still has no dependencies, and
`sdkloom test` runs every scenario through both clients. The Python 2.7 variant has no async client.

Lists page with `paginate: page.cursor({ items, next, param })`, `page.after({ items, more, param, id })` (a bool
field such as `has_more` says another page follows, and the last item's `id` is sent back as `param`: Stripe and Resend
style), `page.offset({ items, param, limit })` or `page.link({ items })` (the Link header's `rel="next"`, GitHub style;
leave `items` out when the operation returns the list) on the operation; every SDK then also has `<operation>All`, an iterator over every item that fetches pages as it goes: `for await`
in TypeScript, a generator in Python, an `Iterable` in Java, a `Pager` in Go, an `Iterator` in Rust and an
`IAsyncEnumerable` in C#.

A cursor can also travel in the request body, as in a GraphQL `POST` whose cursor is `variables.after`:
`paginate: page.cursor({ items, next, body: "variables.after" })`. The path names fields of the body model, every field
before the last a required model and the last an optional string; each call sends a copy of the body with the cursor set.

A model field keeps one name in code and can be sent under another: `replyTo: t.string({ wire: "reply_to" })` (or
`t.wire("reply_to", Model)` for a model, union or list field) is `replyTo` in TypeScript, `reply_to` in Python and Rust,
`replyTo()` in Java, `ReplyTo` in Go and C#, and `reply_to` in every JSON body, response, mock, schema round-trip and
`api.json`. Wire names must be unique within a model, and changing one is a breaking change that `sdkloom diff` reports
(`FIELD-WIRE-CHANGED`).

Path, query and header parameters work the same way: `query: { perPage: t.optional(t.int({ wire: "per_page" })) }` is
`perPage` in the method's arguments and `per_page` in the URL; `path: { receiptId: t.string({ wire: "receipt_id" }) }` is
matched by `/receipts/{receipt_id}`, and `headers: { requestId: t.optional(t.string({ wire: "x-request-id" })) }` is sent
as the `x-request-id` header. Path-template validation, `api.json` and `sdkloom diff` (`PARAM-WIRE-CHANGED`) use the wire
name; generated arguments and options use the name in code.

Which integer type to use: `t.int()` is a whole number that is exact up to 2^53 (`Number.MAX_SAFE_INTEGER`), the most a
JavaScript `number` can hold; the TypeScript SDK throws a `DecodeError` for a larger JSON integer instead of rounding it.
For ids, counters and amounts that can be larger, use `t.int64()` (-2^63 to 2^63-1): a `bigint` in TypeScript (`123n`), an
`int` in Python, a `long` in Java and C#, an `int64` in Go and an `i64` in Rust. It is always a JSON number on the wire,
and every digit survives decoding, encoding, paths, query parameters, mocks and schema round-trips in all six SDKs:
`9007199254740993` and `9223372036854775807` come back unchanged (shared conformance cases 0040 to 0043). A value outside
the 64-bit range is a `DecodeError`. For numbers beyond 64 bits use `t.decimal()` or `t.string()`. `t.int64()` is not
allowed as a `oneOf` variant, as a pagination `offset` or `limit`, or in `logic()`. The TypeScript runtime reads JSON
text with its own `parseJson`, so an integer beyond 2^53 anywhere in a response, even in a field the definition does not
declare, arrives as a `bigint`; `JSON.stringify` cannot write a `bigint`, so use the SDK's own encoding (or a replacer)
when you serialize a decoded model yourself.

A field that is one of several JSON kinds, such as `"to": "a@example.com"` or `"to": ["a@example.com", "b@example.com"]`,
is `to: t.oneOf(t.string(), t.list(t.string()))`. The variants must have different JSON kinds (string, number, bool,
list, or object: a model, map or union) so the value is told apart by its kind, not by a tag; it works as the type of a
model field, or of the items of a list or map field. Every SDK gets a type named after the variants
(`StringOrStringList`, or the `name` in the last argument: `t.oneOf(t.string(), t.list(t.string()), { name: "To" })`):
a union type in TypeScript, `Union` in Python, a wrapper class with `of<Variant>` factories and `is`/`as` accessors in
Java, a sealed class with `From<Variant>` factories and one nullable property per variant in C#, a struct with one
pointer per variant and `MarshalJSON`/`UnmarshalJSON` in Go, and an enum in Rust. Both forms are read and written.

Long-running work is declared with `wait: poll({ poll: "getExport", param: "id", from: "id", field: "status", done:
["succeeded", "failed"] })` on the operation that starts it; every SDK then also has `<operation>AndWait`, which starts
the work and polls on the client's clock (instant with the fake clock in tests) until it is done or `timeoutMs` passes.
The id (`param`) is read from the result and may be a string or an int. Any other parameter of the poll operation that
the starting operation has too, with the same name, location and type (a repository's `owner` and `repo`, say), is passed
on from the arguments of the first call, so `poll({ poll: "getWorkflowRun", param: "runId", from: "id", ... })` works for
`GET /repos/{owner}/{repo}/actions/runs/{runId}`.

File uploads use `body: t.multipart()`: callers build the form with the SDK's `MultipartForm` (`.field(name,
value)`, `.file(name, filename, contentType, bytes)`), sent as multipart/form-data. Name the parts to have the SDK check
the form before it sends anything: `t.multipart({ note: part.field({ optional: true }), file: part.file({ contentType:
"text/csv" }) })` refuses a missing required part, a part nobody declared and a text field sent as a file with an
`ArgumentError`, and gives a file without a content type the one its part declares. `t.multipart()` without arguments
accepts any parts, as before.

Other ways of talking HTTP are operation options, the same in all six SDKs:

- `form: Model` sends the model (flat fields: scalars, enums and lists of them) as `application/x-www-form-urlencoded`
  (OAuth2 token endpoints, Stripe, Twilio): fields sorted by wire name, a list repeats its name, absent and null fields
  are left out, text is percent-encoded like a query string (a space is `+`). The caller passes the model as `body`.
- `contentType: "application/merge-patch+json"` (or `application/vnd.api+json`, `image/png` for `t.bytes()`) replaces the
  default Content-Type of a JSON, bytes or stream body.
- `accept: "text/csv"` is the media type sent in `Accept` and expected back. A JSON one (`application/vnd.api+json`) only
  changes the header; any other one (`text/plain`, `text/csv`, `application/xml`) makes the response text, so
  `returns: t.string()` is the body as it is and never goes through a JSON parser. `t.bytes()` and `t.stream()` take it
  as their `Accept` too.
- `returns: t.optional(Model)` makes the result optional: a `204 No Content`, a `205` or an empty body gives no result
  (`undefined`, `None`, `Optional.empty()`, `Opt` unset, `None`, `null`) instead of an error. A required JSON result with
  no body is a `DecodeError` that names the missing body; a text result is `""`; an operation without `returns` never
  reads the body. A body that can be JSON `null` is `t.nullable(Model)` instead; a result is not both.
- `head()` and `options()` declare HEAD and OPTIONS operations (a HEAD operation has no body and no result).
- `responseHeaders: { etag: t.string(), remaining: t.optional(t.int({ wire: "X-RateLimit-Remaining" })) }` hands the
  headers over, converted to their types (string, int, int64, number, bool, decimal, datetime or an enum; matched
  case-insensitively; a required one the response lacks is a `DecodeError`): `raw.<op>(...).headers` in TypeScript and
  Python, a generated `<Op>Headers` (`Read<Op>Headers(response)` in Go, `read_<op>_headers(&response)` in Rust,
  `<Op>Headers.from(response)` in Java, `<Op>Headers.From(response)` in C#) read from the response of any raw result.

An API with dated versions declares `apiVersions: { header, values }` (oldest first); clients pin one with the
`apiVersion` option (the newest by default), it is sent on every request, and an operation marked `since: "<version>"`
is refused before sending when the client is pinned to an older version. Versions that change paths (`/v1`, `/v2`) are
separate servers or separate SDK definitions.

A path placeholder `{+key}` takes a value with slashes (`"2026/12/receipt.pdf"`), each segment encoded on its own.

Large uploads and downloads use `t.stream()`: a `body: t.stream()` is sent as it is read, with chunked transfer
encoding, and a `returns: t.stream()` result is the response body as it arrives, so neither is held in memory whole.
The caller passes and gets the language's own stream: `AsyncIterable<Uint8Array>` in TypeScript, an iterable of `bytes`
in Python (an iterator, or an async iterator from the async client), `InputStream` in Java, `io.Reader` in Go, `Read` in
Rust and `Stream` in C#. Read a stream result to the end, or close it, to free the connection. An error response is
still read whole. A stream that can be read only once (a generator, an `InputStream`) cannot be sent again, so a retry
of it fails with an error instead of sending an empty body. `t.bytes()` is a value held in memory (`Uint8Array`,
`bytes`, `byte[]`, `[]byte`, `Vec<u8>`), meant for small payloads.

An operation declared with `events: Model` streams server-sent events: the response is read as it arrives and each
event (`event`, `id`, `data`) comes out of an iterator as soon as it is complete: an async generator in TypeScript, a
generator in Python, an `EventStream` (Iterable, Closeable) in Java, `Next`/`Event`/`Err` in Go, an `Iterator` of
`Result` in Rust and an `IAsyncEnumerable` in C#. Typed data is read as JSON; `events: t.string()` keeps it as text.

Webhooks the API sends are declared under `webhooks:` with `webhook({ payload, signature: hmacSignature({...}) })`:
which header carries the HMAC signature (SHA-256, or `algorithm: "sha1"` / `"sha512"`), how it is encoded, what text is signed
(`"{webhook-id}.{webhook-timestamp}.{body}"` for Standard Webhooks, `"{body}"` for GitHub-style) and how old a timestamp may be.
A composite header such as Stripe's `stripe-signature: t=...,v1=...` is described with `composite: { separator: ",", signatureKey: "v1" }`,
`signed: "{@t}.{body}"` (`{@name}` is a parameter of that header) and `timestamp: { key: "t", toleranceSeconds: 300 }`;
parameters with other names (Stripe's `v0`) are ignored and any `v1` may match. Every SDK then has a verify function
(`verifyPaymentEventsWebhook` in TypeScript, `verify_payment_events_webhook` in Python and Rust,
`PaymentsWebhooks.verifyPaymentEvents` in Java, `PaymentsWebhooks.VerifyPaymentEvents` in C#, `VerifyPaymentEventsWebhook`
in Go) that takes the raw body, the headers and the secret, compares in constant time and returns the decoded payload or
fails with `WebhookSignatureError`. To rotate a webhook secret without downtime, pass the current and the previous secret
(a list in TypeScript, Python, Rust, Java and C#; `secret, previous...` in Go): the webhook is accepted when any of them signed it.
Asymmetric signatures (Ed25519, RSA, ECDSA) are not supported yet: RSA and ECDSA are in the standard libraries of Go, Java
and C# only (Ed25519 only in Go and newer Java), Python, Rust and the synchronous TypeScript kit have none, and every SDK
must verify the same way. OAuth client credentials come as a recipe: `sdkloom recipe add oauthClientCredentials`. It fetches one token at a time however many calls
run at once; `oauthRefreshToken` does the same for the refresh token grant. A `t.credential()` config field (the `bearer`
recipe's token, say) takes the secret as text or as a function the SDK calls before every request: a token provider backed by
Vault, AWS STS or a workload identity. An operation's `auth` says which authentication it accepts (OpenAPI `security`):
`auth: []` for a public endpoint, `auth: [[apiKey], [oauth]]` for either.

Business rules the SDK should offer on their own (a fee, a label, a check) are `logic()` functions:
`logic("feeCents", { input: { amountCents: t.int(), country: t.string() }, returns: t.int() }, (input) => …)` in the
definition's `logic: [...]` list. They follow the same subset as middleware ([spec/subset.md](spec/subset.md#logic-functions)),
take int, number, string and bool inputs, and every SDK exports them: `feeCents({ amountCents, country })` in TypeScript,
`fee_cents(amount_cents, country)` in Python and Rust, `PaymentsLogic.feeCents(…)` in Java, `FeeCents(…)` (with an
`error`) in Go and `PaymentsLogic.FeeCents(…)` in C#. Middleware and other logic functions call them too, imported from
any module of the project. A scenario with `"logic": { "name", "args" }` checks that all six
compute the same result.

Middleware is written once, in TypeScript, and transpiled to Python, Java, Go, Rust and C#; a differential test runs
each sample in all six languages and requires identical results. It must stay inside a small subset
([spec/subset.md](spec/subset.md)); anything outside it stops the build with a rule number and the line. To keep a
middleware exactly as written in one language, put a native version in `custom/python/middleware.py`,
`custom/java/Middlewares.java`, `custom/go/middleware.go`, `custom/rust/middleware.rs` or `custom/csharp/Middleware.cs`;
it replaces the transpiled one.

Tests are written once too. `tests/*.test.ts` run in TypeScript and are transpiled to Python `unittest`, Java, Go
(`go test`), Rust (an integration test, `cargo test`) and C# (the kit's minimal runner) when `sdkloom test` runs, on every
runtime version you support; a test that uses something outside the test subset is skipped for that language, and the
output says which rule it breaks. Native tests run as well: `tests/python/test_*.py`, `tests/java/**/*Test.java`, `tests/go/*_test.go`,
`tests/rust/*.rs` (integration tests) and `tests/csharp/*.cs` (public static methods of `*Tests` classes). `testMiddleware()`
from `@sdkloom/core` tests one middleware on its own.

A scenario says which layer of the call it asserts. `expectRequest` is the request the SDK sent. `expect.wire` is the
result re-encoded as the JSON an HTTP body carries, under the API's own names (`reply_to`); `expect.decoded` is the
result as the SDK hands it to its user, under the field names of the definition (`replyTo`), so a response with wire
aliases can be checked for decoding to the right fields. Give `wire`, `decoded` or both, or `error` instead. `equals` is the
older name of `wire` and still works. When a scenario fails, each problem starts with the layer: `request:`,
`wire response:`, `decoded result:` (or `sdk result:` for an error). `decoded` is reported by the TypeScript SDK today;
other languages show `n/a` for that scenario unless the wire layer fails, and `sdkloom test --strict` fails on it.

See [examples/payments](examples/payments): its middleware and tests exist only in TypeScript, and the same scenarios
pass in all six languages.

An existing API can start from its OpenAPI 3.0 or 3.1 document (JSON): `sdkloom import openapi openapi.json` writes
`sdk/index.ts` once, and from then on that file is the definition you edit. The import then builds the definition; if
that fails, it prints the build errors, leaves the file for you to fix, and exits nonzero.
[examples/openapi-shop](examples/openapi-shop) is generated this way and passes its scenarios in all six languages.
Warnings are summarized by kind with a count (`warning: … (and 41 more cookie-parameter)`); `--diagnostics` and
`--checklist` list every one.

**Carried over.** Component schemas become models; `allOf` is merged; `oneOf`/`anyOf` with a discriminator becomes a
union, and a `oneOf` of options with different JSON kinds in a model field (a string or an array) becomes `t.oneOf`.
Nullable schemas (3.0 `nullable`, 3.1 `type: [..., "null"]`) stay nullable in model fields, and a response body that
can be `null` is a nullable result (`returns: t.nullable(Pet)`; the SDK returns null, in every language). Enums keep
their non-empty, distinct string members. `readOnly` properties are left out of request models and `writeOnly` ones out
of response models: a model that has either (directly or through the models it uses) is declared once per direction,
`Pet` for responses and `PetInput` for requests. A query parameter that is a list is sent as repeated parameters
(`style: form`, `explode: true`), and a flat object in `form`/`deepObject` style becomes one parameter per property
(`filter[kind]`). Multipart bodies become `t.multipart()` (with their parts when the schema lists properties), form-urlencoded
bodies become `form:`, custom JSON media types `contentType` and `accept`, text responses `returns: t.string()` with `accept`, a
204 next to a JSON response an optional result, success headers `responseHeaders`, HEAD and OPTIONS operations `head()` and
`options()`, `text/event-stream` responses become `events`, 4xx/5xx
responses become named errors (the first 2xx, or a `2XX` range, is the result), and `integer` becomes `t.int()` (an
`int64` format is counted in a warning: change the ids that can exceed 2^53 to `t.int64()`). Security schemes are
listed with the recipe to add. In 3.1, top-level `webhooks` have their payload types imported as models and each one
listed in a comment.

**Lossy** (a warning that `--strict` fails on): recursive schemas with no way out (required, non-null references all
the way round: the reference that closes the cycle becomes a map of strings; other recursion becomes `t.lazy()`), cookie
parameters, TRACE operations, a `oneOf` without a discriminator whose options share a JSON kind (objects are fine when
their required fields tell them apart), non-string enum
members, a schema of several types, `null` where sdkloom allows none (list items, map values, request bodies,
events, error bodies and parameters are read as non-null), parameters sdkloom cannot send as one value or a repeated
list (a `oneOf`, a nested list or a free-form object, or an array in the `form` style without `explode`, or in the
comma, pipe, space or path styles: each is a string you encode yourself), responses other than the first 2xx and
explicit 4xx/5xx statuses, a `default` or `4XX`/`5XX` response that describes a JSON body (no status names an error to type
it with, so the caller gets the generic `ApiError` with the body untyped; add the real status to the operation's
`errors` if the typed body matters), 3.1 webhooks (the document does not say how they are signed, so add
`webhook({ payload, signature: hmacSignature(...) })` yourself), callbacks, and `const`/`not`/`patternProperties`/`if`.
**Notes** that carry no loss: a relative server URL (placeholder host), a `default` or `4XX`/`5XX` response without a
body (it reaches the caller as the generic `ApiError` with the status and the request id; a `default` that is an
operation's only response is its result), empty or repeated enum members left out (decoding keeps a value the enum does not list), and a security scheme
without a recipe.

**Unsupported.** YAML documents and Swagger 2.0 are rejected with a message (convert them to OpenAPI 3 JSON). Everything
else imports, and the importer never writes a type the IR refuses: [examples/openapi-corpus](examples/openapi-corpus)
imports documents shaped like GitHub, Stripe, Petstore 3, DigitalOcean and Asana, builds each for all six languages and
reports it as buildable, lossy or unsupported (`node scripts/openapi-corpus.ts`, offline; `npm run verify` runs it).

### Overlays, subsets, diagnostics and drift

Importing is a starting point, and the next version of the document should not erase what you changed. Keep those changes
in an overlay, a JSON file of its own that `import openapi --overlay <file>` applies to the document before importing it,
so importing a newer document again with the same overlay gives the same names, docs and exclusions. A plain re-import
refuses to overwrite `sdk/index.ts`; `--force` replaces it with the new import, which is why your changes belong in the
overlay and not in the generated file.

```json
{
  "info": { "title": "Zoo Keeper" },
  "operations": {
    "listAnimals": { "name": "animals", "doc": "Every animal we keep" },
    "GET /animals/{id}": { "name": "animal", "deprecated": true },
    "checkHealth": { "exclude": true }
  },
  "models": { "Animal": { "name": "Creature", "doc": "Something that lives here", "fields": { "name": "What the keepers call it" } } },
  "select": { "tags": ["animals"] },
  "acknowledge": ["cookie-parameter:getAnimal"]
}
```

Operations are found by `operationId` or by `METHOD /path`, models by their component schema name. An entry that matches
nothing in the new document (the operation was renamed upstream, say) is reported as an `overlay-unused` diagnostic, and a
mistake in the overlay itself (an unknown key, a wrong type) is an error, so a typo is never ignored silently. Field
descriptions apply to fields of a plain type; a field of a `$ref` type has none of its own. sdkloom definitions have no
default values yet, so an overlay cannot add them.

**Subsets.** `--tags a,b`, `--operations getPet,"GET /pets"` and `--models Pet` keep only some operations (an operation
is kept when it matches any of them; `--models` keeps the operations that use a model, directly or through other
models). Only the models the kept operations use are written, transitively, so a focused SDK stays small. `select` in the
overlay is the same list kept in the file; the command line adds to it, and `exclude` wins over both. A selection that
matches nothing is an error.

**Diagnostics.** Everything the importer could not carry over exactly is a diagnostic with a stable `code`, a
`location`, whether it is `lossy` (omitted or approximated: see the list under **Lossy** above), a `suggestion` and the `fragment` of the document
it is about:

```sh
sdkloom import openapi openapi.json --json                          # print the report as JSON instead of text
sdkloom import openapi openapi.json --diagnostics report.json       # also save it (works with the text output)
sdkloom import openapi openapi.json --checklist review.md           # a Markdown review checklist with the fragments
sdkloom import openapi openapi.json --dry-run --strict --json       # CI: report and fail, write nothing
```

`--strict` exits 1, and writes no definition, when any lossy diagnostic is left. To accept one, add it to the overlay's
`acknowledge` list (a code, or `code:location`); it then stays in the report as acknowledged and no longer fails
`--strict`. The report is `{ "schemaVersion": 1, "command": "import openapi", "input", "ok", "strict", "written",
"summary": { "operations": { "total", "selected" }, "models": { "total", "declared" }, "overlayApplied" }, "diagnostics": [ … ] }`.

**Drift.** `sdkloom contract --openapi openapi.json --base-url <url>` calls every read operation of the live API
through a definition imported from the document (with the same `--overlay`, `--tags`, `--operations` and `--models`), in a
temporary project, so no project is needed. An answer that does not decode, a missing required field, or a field the
API sends that the document does not describe is drift: the run exits 1. `--args`, `--config` and `--allow-write` work
as for the project's own contract check, and `--json` prints the results (`schemaVersion`, `source`, `drift`, `ok`,
`results`).

### Organization policy

The release gate holds one project's test run to its own matrix. An organization that ships many SDKs also needs rules
that are defined once and apply to all of them. Write them in `sdkloom.policy.json` and run `sdkloom policy check`:

```json
{
  "version": 1,
  "name": "acme",
  "licenses": { "allow": ["Apache-2.0", "MIT"], "deny": ["AGPL-3.0-only"] },
  "naming": { "project": "^[a-z][a-z-]*$", "packages": { "typescript": "^@acme/", "python": "^acme-", "*": "^acme" } },
  "runtimeBaselines": { "typescript": { "minimum": "18" }, "python": { "minimum": "3.8" } },
  "apiVersioning": { "required": true, "header": "acme-version", "pattern": "^\\d{4}-\\d{2}-\\d{2}$", "semver": true },
  "provenance": { "lock": true, "sbom": true },
  "releaseApprovals": { "required": 2, "roles": ["security"] }
}
```

Every section is optional (a policy needs at least one), and an unknown key or version is an error, so a typo cannot
loosen a rule:

| Rule | What it checks | Result ids |
| --- | --- | --- |
| `licenses` | `publish.license` is an approved SPDX id; an expression (`MIT OR GPL-3.0-only`) passes when one alternative is entirely approved; `deny` always wins; `required: false` allows no license | `license.approved` |
| `naming` | the project name and each package name match a regular expression, picked by target (`python-py27`), then language, then `*` | `naming.project`, `naming.package` |
| `runtimeBaselines` | per target or language, the SDK's supported range reaches the baseline (`minimum`) and the baseline is among the tested versions | `runtime.baseline` |
| `apiVersioning` | `apiVersions` is declared (`required`), sent in the named `header`, every value matches `pattern`, and the SDK's own version is semantic (`semver`) | `api-versioning.declared`, `.header`, `.pattern`, `.sdk-version` |
| `provenance` | the generated code is exactly what `sdkloom.lock.json` records (`lock`, default true); each package has an SBOM naming the current lock (`sbom`) | `provenance.lock`, `provenance.sbom` |
| `releaseApprovals` | `sdkloom.approvals.json` approves this SDK version: `required` distinct people, and every named role | `release.approvals` |

Approvals are recorded next to `sdkloom.config.ts` (or in the file `--approvals` names), by whatever process the
organization trusts to write it, for example a CI job that reads a protected-environment approval:

```json
{ "version": 1, "release": "1.4.0", "approvals": [{ "by": "alice", "role": "security" }, { "by": "bob", "role": "platform" }] }
```

**Defined once, applied everywhere.** The policy is read from, most specific first: `--policy <file>`, the
`SDKLOOM_POLICY` environment variable (an organization sets it once for every job), then the nearest `sdkloom.policy.json`
in the project's directory or one of its parents (a workspace or monorepo root holds one for all its projects).
`sdkloom policy check apps/billing apps/payments libs/*` checks several projects in one run against that one policy; a
directory that is not a project fails with its reason.

**Local and CI.** A local run needs no release infrastructure: it never publishes and never asks for approvers. The
generated code must still match the lock, but a missing SBOM (`sdkloom publish --dry-run` writes it) and missing release
approvals are reported as `advisory` and do not fail the check. `--require-approvals` makes approvals fail the check;
`--ci` enforces approvals and SBOMs. `sdkloom verify` runs the check the local way when a policy applies.

**Audit report.** `--json` prints one stable document on stdout and `--out <file>` also saves it, for a CI artifact. It is
sorted and holds no timestamps or machine paths: the same policy and project give the same bytes, and `policy.sha256`
says exactly which rules were applied. The exit code is 1 when any result is `failed`, never for an `advisory`.

```json
{ "schemaVersion": 1, "policyVersion": 1, "mode": "ci", "approvalsEnforced": true, "ok": false,
  "policy": { "name": "acme", "source": "sdkloom.policy.json", "sha256": "…" },
  "counts": { "passed": 9, "failed": 1, "advisory": 0 },
  "projects": [ { "path": "apps/billing", "name": "billing", "version": "1.4.0",
    "results": [ { "rule": "license.approved", "status": "failed", "detail": "GPL-3.0-only is not an approved license (approved: Apache-2.0, MIT)" } ] } ],
  "violations": [ "apps/billing license.approved: GPL-3.0-only is not an approved license (approved: Apache-2.0, MIT)" ],
  "advisories": [] }
```

Statuses are `passed`, `failed` and `advisory`; a rule the policy does not define produces no result.

### Try an OpenAPI document first

`sdkloom try openapi.json` answers "can sdkloom make a useful SDK from this?" without touching your project. It
imports the document, builds it and runs the generated SDK's schema round-trip checks, per language, in a temporary
directory that is removed before the command exits; nothing is written to the current directory. The languages are
`--targets typescript,python,…`, else those in the `sdkloom.config.ts` of the current directory, else TypeScript.

```text
sdkloom try openapi.json
Import: 2 operations, 1 model, 0 other types
typescript: build pass, test pass
python: build pass, test pass
Result: ok; nothing in your project was changed
```

The exit status is 0 when the import and every language succeed, 1 when the document cannot be imported or any
language fails to build or test (its diagnostics are in the report), and 2 for a usage error. A language whose
runtime is not installed here is reported as `not run` and does not fail the trial; `--strict` makes it, and any
missing runtime version, fail.

`--json` prints only this document (the same keys and order on every run, with no timestamps or paths):

```json
{
  "schemaVersion": 1,
  "command": "try",
  "input": "openapi.json",
  "ok": true,
  "import": { "ok": true, "counts": { "operations": 2, "models": 1, "otherTypes": 0 }, "diagnostics": [] },
  "targets": [
    { "language": "typescript", "ok": true, "build": { "status": "pass", "diagnostics": [] }, "test": { "status": "pass", "diagnostics": [] } }
  ]
}
```

`counts.models` are the named object types, `otherTypes` the named enums, unions and `oneOf`s; `counts` is `null` when
the import failed. A diagnostic is `{ "severity": "error" | "warning" | "info", "message": "…" }`; the messages are for
people and may change, the other fields may not without a new `schemaVersion`. `build.status` and `test.status` are
`pass`, `fail`, `not-run` (no runtime for the language here) or `skipped` (an earlier step failed). `targets` follows
the order `typescript, python, java, go, rust, csharp`, limited to the languages tried.

## Moving an existing SDK

[skills/migrate-to-sdkloom](skills/migrate-to-sdkloom/SKILL.md) is an agent skill (it works as a checklist for people
too) that moves an SDK you already ship into sdkloom: inventory, definition, behaviour, scenarios, a comparison of
the old and new public API per language, and a release plan. What sdkloom cannot express yet is written up as an
[SDK gap](.github/ISSUE_TEMPLATE/sdk-gap.yml) issue, so it can be fixed for everyone.

## Development

Requires Node.js 24+, Python 3.8+, a JDK 11+ (sources are compiled with `--release 11`, the Java 8 variant with
`--release 8`), Go, Rust (rustup, with the 1.70 toolchain) and a .NET SDK (8 and 10). More versions make `npm run verify`
cover more of the matrix: Node 18, Python 3.8 and 3.15, JDK 8, 11 and 21, Go 1.18 and the latest; Python 2.7 runs in a
container when Docker (or a compatible engine) answers. No third-party libraries anywhere; the TypeScript compiler is
the only dev dependency.

```sh
npm install
npm run check:pr    # quick local checks against origin/main
npm audit --audit-level=high
npm run verify      # typecheck, tests + 80% coverage, kit/spec/conformance checks
node packages/cli/src/main.ts help
```

Run the [contributor checks](CONTRIBUTING.md#pull-requests) locally. GitHub does not run checks for this repository.

The website in [site/](site/) is a separate Astro project (shadcn/ui, Tailwind) with its own dependencies; sdkloom and
the SDKs it generates still have none. `node scripts/build-site.ts` measures the repository for it: it builds
`examples/payments`, counts and quotes its generated code, and reads the saved output of real `sdkloom test` and
`sdkloom diff` runs (`site/data/`) into `site/src/data/measured.json`. `cd site && npm run deploy` builds the site and
publishes it to Cloudflare with Wrangler.

Want another language? [kits/README.md](kits/README.md) explains how to add one, with a skeleton in [kits/template](kits/template).
See [CONTRIBUTING.md](CONTRIBUTING.md). Getting help and what is supported: [SUPPORT.md](SUPPORT.md).

## License

[Apache-2.0](LICENSE)
