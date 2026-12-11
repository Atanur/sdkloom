# Changelog

## 0.4.0 (2026-12-11)

### Features

- import date, uuid, base64 and free-form schemas, recursive references and object oneOfs
- dates, uuids, unknown, base64 bytes, recursive types and forward-compatible oneOf in the C# SDK
- dates, uuids, unknown, base64 bytes, recursive types and forward-compatible oneOf in the Java SDK
- dates, uuids, unknown, base64 bytes, boxed recursion and forward-compatible oneOf in the Rust SDK
- dates, uuids, unknown, base64 bytes, pointer recursion and forward-compatible oneOf in the Go SDK
- dates, uuids, unknown, base64 bytes, recursive types and forward-compatible oneOf in the Python SDK
- dates, uuids, unknown, base64 bytes, recursive types and forward-compatible oneOf in the TypeScript SDK
- built-in retries, redirect policy, pooled connections and closable clients
- built-in retries, redirect policy, call options and Client.Close
- built-in retries, redirect policy, _with call options, keep-alive pooling and a bounded async pool
- built-in retries, redirect policy, CallOptions overloads and AutoCloseable clients
- built-in retries, redirect policy, CallOptions on every method and IDisposable clients
- author workflow skills and a repeatable agent task evaluation
- machine-readable CLI contracts and an optional stdio MCP server
- atomic state lease, operation skip, credential providers and mTLS options
- logic-only packages, portfolio check and community kit scaffolding
- atomic state lease, operation skip and credential providers
- atomic state lease, operation skip and credential providers
- atomic state lease, operation skip and credential providers
- atomic state lease, operation skip and credential providers
- operation skip, credential providers and TLS/mTLS transport
- built-in retries, redirect policy, call options and close()
- add resilience recipes, starters, OpenAPI recommendations and watch workflow
- stream Read bodies and BodyStream results instead of buffering them
- release readiness check, GitHub Actions workflow generator and partial-release recovery
- stream System.IO.Stream bodies and results instead of buffering them
- stream io.Reader bodies and results instead of buffering them
- stream InputStream bodies and results instead of buffering them
- stream t.stream() bodies and results instead of buffering them
- stream t.stream() bodies and results instead of buffering them
- recursive types (t.lazy), t.unknown(), t.date(), t.uuid() and object oneOf variants in the core and IR
- documentation coverage report and opt-in agent guidance for generated packages
- atomic state lease, credential config fields and per-operation auth in core and IR

### Fixes

- resolve cross-branch integration issues and regenerate lock files
- schema samples and fake server examples end recursive unions and cover the new types
- typecheck the resilience tests and cite RFC 9110's Retry-After wording verbatim
- drop the no-op working directory from workspace release workflows and give Java a real install command
- single-flight OAuth2 refresh, safe expires_in and redacted token errors

### Other

- recursive types, t.unknown(), dates, uuids and object oneOfs; refresh lock files for the new kit blocks
- regenerate lock files for the new kit blocks
- a HEAD stays a HEAD when a redirect turns the method into GET
- list the retry and maxRedirects options in the generated README
- add redirect, retry, chunked, truncated-body and timeout conformance cases
- shared type system fixture for the generators
- update example lock files for the streaming kit blocks
- describe streamed uploads and downloads with t.stream()
- bump the actions group with 2 updates

## 0.3.1 (2026-12-09)

### Fixes

- run the typecheck through node so check:pr works on Windows
- parse kit files with CRLF line endings so Windows checkouts pass

### Other

- make CLI tests pass on Windows

## 0.3.0 (2026-12-08)

### Features

- HTTP protocols: form-urlencoded, custom media types, text results, 204 No Content, HEAD/OPTIONS, response headers and typed multipart (#88)
- request lifecycle events, tracer and traceparent hooks, multiple listeners, request ids and Rust Error::source in all six SDKs (#28) (#87)
- SDK packaging and ecosystem readiness for TypeScript, Python, Go, Rust, Java and C# (#86)
- OpenAPI importer builds real-world documents, nullable results, and an offline corpus (#85)
- .sdkloomignore, CRLF-safe build --check, CLI flags, error snippets and CI supply-chain hardening (#83)
- t.int64() keeps 64-bit integers exact in all six SDKs (#82)
- cursor pagination in the request body, and polling with several parameters and an int id (#79)
- multi-SDK workspace manifest with organization defaults (#77)
- OpenAPI import overlays, subset selection, strict diagnostics and drift check (#78)
- string and array methods in the middleware subset (split, slice, indexOf, trim, case, replace, join, toSorted) (#80)
- webhook secret rotation, composite signature headers and HMAC-SHA1/SHA512 (#31) (#81)
- separate public and wire names for path, query and header parameters (#76)
- sdkloom adapter rust ureq|reqwest writes a TLS transport crate so the Rust SDK can call https (#75)
- organization-level policy checks and machine-readable audit reports (#46) (#74)
- generated package READMEs with install, auth, pagination, errors and validated examples (#40) (#70)
- populate the shared conformance suite and report skipped targets (#39) (#69)
- scenarios assert the wire result, the decoded SDK result, or both (#36) (#68)
- add sdkloom try, a safe OpenAPI trial command with an actionable report (#67)
- release gate policy enforcing complete target/runtime matrices with zero skips (#45) (#65)
- opt-in write operation checks for sdkloom contract (#64)
- make multi-registry publish resumable and per-target (#16) (#62)
- report operation and error coverage separately and group shared error mappings (#63)
- contract --strict fails when a read operation was skipped (#51)
- the release script continues from the bump, the release commit or the tag

### Fixes

- use %r in Python redaction repr tests for Python 2.7 compatibility
- read-only sdkloom mount in containers, contained gpg signing paths, regression tests for CLI hardening (#73)
- redact t.secret() values and credential headers across all six SDKs (#71)
- record redacts bearer tokens, cookies and personal data by default (#19) (#66)
- gate diff in CI, fail strict on skipped tests, and support C# on .NET 8+ (#61)
- check output directories before deleting and write builds through staging (#52)
- refuse Math.random and randomUUID in logic functions (SL-L003) (#50)
- compare expectRequest.query with the parsed query string (#49)
- harden containers, paths, registry uploads and secret input
- refuse Link pagination URLs outside the base origin unless allow-listed
- split doc comments on every line terminator and harden Javadoc, C# and TS names
- harden redirects, OpenAPI import, int64 decoding and recorded scenarios

### Other

- allow partial typescript runtime in conformance-run CI test (#72)
- remove local node_modules symlink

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
