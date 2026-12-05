# sdkloom

> Write your SDK once in TypeScript. Build, test, version and publish idiomatic SDKs for many languages.

**Status:** early planning — not usable yet.

## What it is

sdkloom is an open-source toolchain for SDK authors:

- **Define once** — describe endpoints, types and auth, and write custom client-side logic, in TypeScript using `@sdkloom/core`.
- **Generate idiomatic SDKs** — TypeScript, Python, Java, .NET, Rust (more later), with no extra runtime for the declarative layer.
- **Test everywhere** — write tests once; sdkloom runs them against every generated SDK and reports a cross-language conformance matrix.
- **Version safely** — API-surface diffs drive semver bumps, with language-aware breaking-change detection.
- **Ship** — package, sign and publish to npm, PyPI, Maven Central, NuGet and crates.io from one command.

## Development

Requires Node.js 24+. No runtime dependencies; the TypeScript compiler is the only dev dependency.

```sh
npm install
npm run verify      # typecheck, tests + 80% coverage, kit/spec/conformance checks
node packages/cli/src/main.ts help
```

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[Apache-2.0](LICENSE)
