# Changelog

## 0.2.0 (2026-12-06)

### Features

- expand SECURITY.md and write a SECURITY.md template for SDK authors in sdkloom init
- t.oneOf for fields of one of several JSON kinds
- separate wire names for fields
- page.after pagination by a has_more flag and the last item's id
- opt-in async client for Python (asyncio, blocking client on executor threads)
- opt-in async client for Rust (std only, blocking call on a thread)
- transpile TypeScript tests to C# (#7)
- transpile TypeScript tests to Rust (#7)
- transpile TypeScript tests to Go (#7)
- new logo and a four-step hero animation on the website
- sdkloom compare <language> <path> checks an old SDK against the generated one
- sdkloom init --targets and --empty (#9)
- npm run release, a local release script; CHANGELOG.md
- parse sdkloom init --targets (#8)

### Fixes

- Python 2.7 hands a streamed body over as it arrives
- the changelog leaves out commits that only change the website
- the changelog leaves out the website's own commits
- import openapi replaces the untouched sample definition from sdkloom init
- run the Python kit tests by module name so a line can leave out a file's tests

### Other

- the npm tarball test no longer depends on the terminal's colour settings
- wider timing margins in the TypeScript streaming transport test
- the npm package leaves out the kit template and its guide
- adopt the Contributor Covenant 2.1 as the code of conduct
- add a guide and a checked skeleton kit for adding a language
- define sdkloom's version, deprecation and security-fix policy
- add SUPPORT.md with supported runtimes, end-of-life policy and where to ask
- README with a centred tagline, npm badges and the real test matrix
- the Rust one-of mismatch test checks the error's path and message
- the async edge test sends the renamed field by its wire name
- tests are transpiled to all six languages
- quick pull request checks; issue forms and a pull request checklist
- install with npx, npm, pnpm, yarn or bun (sdkloom 0.1.0 is on npm)

## 0.1.0 (2026-12-06)

The first release on npm: `sdkloom` (the command) and `@sdkloom/core` (the definition API).

- One TypeScript definition generates zero-dependency SDKs for TypeScript, Python, Java, Go, Rust and C#.
- Middleware and logic functions written once in a checked TypeScript subset, transpiled to every language.
- One scenario suite run against every SDK on the oldest and newest supported runtime; opt-in Python 2.7 and Java 8 packages.
- Breaking changes rated per language (`sdkloom diff`), versioning and changelogs (`sdkloom version`), packaging for npm, PyPI, Maven Central, Go modules, crates.io and NuGet (`sdkloom publish`).
- OpenAPI 3.0/3.1 import, `sdkloom contract` against a real API, recipes for auth, retries, signing and idempotency.
