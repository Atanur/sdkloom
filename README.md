# sdkloom

> Write your SDK once in TypeScript. Build, test, version and publish idiomatic SDKs for many languages.

**Status:** pre-release. TypeScript (Node 18+), Python (3.8+) and Java (11+) SDKs are generated and tested; publishing is not built yet.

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
sdkloom test           # every scenario in every language, then your tests per language
```

```text
                                 typescript  python  java
0001-create-payment              ✓           ✓       ✓
0002-payment-not-found           ✓           ✓       ✓
4 cases · 12 passed · 0 failed · 0 n/a · 0 not run
```

Every generated SDK uses only its language's standard library and ships typed mocks, a fake clock and example values for your tests.

Middleware is written once, in TypeScript, and transpiled to Python and Java. It must stay inside a small subset
([spec/subset.md](spec/subset.md)); anything outside it stops the build with a rule number and the line. To keep a
middleware exactly as written in one language, put a native version in `custom/python/middleware.py` or
`custom/java/Middlewares.java`; it replaces the transpiled one.

| | Your tests |
|---|---|
| TypeScript | `tests/*.test.ts` (`node:test`) |
| Python | `tests/python/test_*.py` (`unittest`) |
| Java | `tests/java/**/*Test.java` (built-in `@Test` runner) |

See [examples/payments](examples/payments): its timing, bearer and retry middleware exist only in TypeScript.

## Development

Requires Node.js 24+, Python 3.8+ and a JDK 11+ (sources are compiled with `--release 11`). No third-party libraries anywhere; the TypeScript compiler is the only dev dependency.

```sh
npm install
npm run verify      # typecheck, tests + 80% coverage, kit/spec/conformance checks
node packages/cli/src/main.ts help
```

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[Apache-2.0](LICENSE)
