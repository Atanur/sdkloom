# Changelog

## 0.1.0 (2026-12-06)

The first release on npm: `sdkloom` (the command) and `@sdkloom/core` (the definition API).

- One TypeScript definition generates zero-dependency SDKs for TypeScript, Python, Java, Go, Rust and C#.
- Middleware and logic functions written once in a checked TypeScript subset, transpiled to every language.
- One scenario suite run against every SDK on the oldest and newest supported runtime; opt-in Python 2.7 and Java 8 packages.
- Breaking changes rated per language (`sdkloom diff`), versioning and changelogs (`sdkloom version`), packaging for npm, PyPI, Maven Central, Go modules, crates.io and NuGet (`sdkloom publish`).
- OpenAPI 3.0/3.1 import, `sdkloom contract` against a real API, recipes for auth, retries, signing and idempotency.
