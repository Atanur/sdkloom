# sdkloom

> Write your SDK once in TypeScript. Build, test, version and publish idiomatic SDKs for many languages.

**Status:** pre-release. TypeScript (Node 18+), Python (3.8+) and Java (11+) SDKs are generated, tested, versioned and packaged for npm, PyPI and Maven Central, with opt-in packages for Python 2.7 and Java 8.

## What it is

sdkloom is an open-source toolchain for SDK authors:

- **Define once** — describe endpoints, types and auth, and write custom client-side logic, in TypeScript using `@sdkloom/core`.
- **Generate idiomatic SDKs** — TypeScript, Python, Java, .NET, Rust (more later), with no extra runtime for the declarative layer.
- **Test everywhere** — write tests once; sdkloom runs them against every generated SDK and reports a cross-language conformance matrix.
- **Version safely** — API-surface diffs drive semver bumps, with language-aware breaking-change detection.
- **Ship** — package, sign and publish to npm, PyPI, Maven Central, NuGet and crates.io from one command.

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
  },
});
```

```sh
sdkloom build          # generated/<language>/ + sdkloom.lock.json + api.json
sdkloom build --check  # fails if anything was edited by hand or is out of date
sdkloom test           # scenarios and schema round-trips in every language, your tests in every language, API coverage
sdkloom serve          # a fake API with example data for every operation, for any SDK or team
sdkloom recipe add retry   # ready-made middleware (retry, timing, bearer, basic, apiKeyHeader, userAgent, apiVersionHeader)
sdkloom record getPet --args '{"id":"p1"}' --config '{"apiKey":"…"}'   # one real call saved as a scenario, secrets masked
```

Releasing:

```sh
sdkloom diff [--behavior]  # API changes since the last tag, per language, and the version they need
sdkloom version            # next version, CHANGELOG entry, migrations/<version>.md for breaking changes
sdkloom verify             # build --check, tests, version check, packaging — everything before a release
sdkloom publish --dry-run  # dist/: npm tarball, Python wheel, Maven Central bundle, each with a CycloneDX SBOM
sdkloom publish --yes      # upload (needs NPM_TOKEN, PYPI_TOKEN, MAVEN_CENTRAL_TOKEN, SDKLOOM_GPG_KEY)
```

A change can break one language and not another: reordering path parameters breaks Python and Java (positional) but
not TypeScript (named); making a response field required breaks Java (its accessor stops returning `Optional`).
`sdkloom diff` reports each change per language.

`sdkloom test` runs every scenario on the oldest and newest version each package supports, using the interpreters and
JDKs it finds on the machine (or the ones named by `SDKLOOM_PYTHON_3_8`, `SDKLOOM_JAVA_HOME_11`, `SDKLOOM_NODE_18`, …).
`--container` runs the versions that are missing in their official images (`python:2.7-slim`, `eclipse-temurin:8-jdk`,
`node:18-slim`); `--strict` fails when a version did not run.

```text
                                 typescript@18  typescript@24  python@3.8  python@3.15  python-py27@2.7  java@11  java@21  java-jdk8@8
0001-create-payment              ✓              ✓              ✓           ✓            ✓                ✓        ✓        ✓
0002-payment-not-found           ✓              ✓              ✓           ✓            ✓                ✓        ✓        ✓
4 cases · 32 passed · 0 failed · 0 n/a · 0 not run
```

Older versions are never dropped; they are separate packages the author opts into, with the same API and version:

```ts
python: { package: "example-payments", variants: { py27: {} } },   // example-payments-py27: no annotations or dataclasses
java: { package: "com.example.payments", variants: { jdk8: {} } },  // payments-jdk8: HttpURLConnection instead of java.net.http
```

`sdkloom variants <language>` lists what a kit offers. `sdkloom doctor` shows, for every package, the runtimes found for
its versions and what is known about them (end of life, TLS requirements), with sources; it only informs. The TypeScript
SDK uses web-standard APIs only, and `sdkloom test` says so (or lists the Node.js-only calls a custom middleware adds).

Every generated SDK uses only its language's standard library and ships typed mocks, a fake clock and example values for your tests.

Middleware is written once, in TypeScript, and transpiled to Python and Java. It must stay inside a small subset
([spec/subset.md](spec/subset.md)); anything outside it stops the build with a rule number and the line. To keep a
middleware exactly as written in one language, put a native version in `custom/python/middleware.py` or
`custom/java/Middlewares.java`; it replaces the transpiled one.

Tests are written once too. `tests/*.test.ts` run in TypeScript and are transpiled to Python `unittest` and to Java
when `sdkloom test` runs; a test that uses something outside the test subset runs in TypeScript only, and the output
says which rule it breaks. Native tests in `tests/python/test_*.py` or `tests/java/**/*Test.java` run as well, and
`testMiddleware()` from `@sdkloom/core` tests one middleware on its own.

See [examples/payments](examples/payments): its middleware and tests exist only in TypeScript and run in all three
languages.

## Development

Requires Node.js 24+, Python 3.8+ and a JDK 11+ (sources are compiled with `--release 11`, the Java 8 variant with
`--release 8`). More versions make `npm run verify` cover more of the matrix: Node 18, Python 3.8 and 3.15, JDK 8, 11
and 21; Python 2.7 runs in a container when Docker (or a compatible engine) answers. No third-party libraries anywhere;
the TypeScript compiler is the only dev dependency.

```sh
npm install
npm run verify      # typecheck, tests + 80% coverage, kit/spec/conformance checks
node packages/cli/src/main.ts help
```

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[Apache-2.0](LICENSE)
