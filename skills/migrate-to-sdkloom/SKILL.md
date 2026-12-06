---
name: migrate-to-sdkloom
description: Move an existing API SDK (hand-written in TypeScript, Python, Java, Go, Rust or C#, generated from OpenAPI, or both) into sdkloom, so one TypeScript definition generates, tests and versions every language. Use when someone wants to adopt sdkloom for an SDK they already ship, or asks how their SDK's features map onto sdkloom. Also tells you how to report or contribute what sdkloom is missing.
---

# Migrate an existing SDK to sdkloom

You are moving an SDK that already has users. The goal is the same public behaviour, written once: a definition in
`sdk/index.ts`, middleware and logic in TypeScript, scenarios that prove every language behaves alike. Users of the
old SDK should upgrade with as few changes as possible, and every change they do need is written down.

Work in the order below. Each step ends with a check; do not move on while it fails. Keep a running **migration
log** (`MIGRATION-LOG.md` in the project) with what you mapped, what you could not, and why: the author reads it to
review the migration, and its last section becomes the list of gaps to report to sdkloom.

## 0. Get sdkloom

sdkloom is not on npm yet. Clone it once and call the command by its path (Node.js 24+, nothing to install):

```sh
git clone https://github.com/Atanur/sdkloom ~/sdkloom
alias sdkloom="node ~/sdkloom/packages/cli/src/main.ts"
sdkloom help
```

A project anywhere on disk can `import … from "@sdkloom/core"`; the command supplies it.

## 1. Inventory the existing SDK

Read the SDK(s), not only the docs. Fill this table in the migration log, one row per item:

| What | Where to look |
|---|---|
| Package names and coordinates per language (npm, PyPI, Maven group/artifact, Go module, crate, NuGet id) | package.json, pyproject/setup.py, pom.xml/build.gradle, go.mod, Cargo.toml, .csproj |
| Current version and the oldest runtime each package supports | same files, CI matrix |
| Base URLs / environments | client constructor |
| Auth (bearer, API key header, basic, OAuth client credentials, request signing) | client constructor, interceptors |
| Every operation: method, path, path/query/header params, body, result, error statuses | resource classes |
| Models, enums, unions (and their discriminator field), nullable vs optional fields | models folder |
| Retries, timeouts, idempotency keys, user agent, API version header | HTTP layer, interceptors |
| Pagination style (cursor, offset, Link header) | list methods |
| Streaming (SSE), uploads (multipart), downloads (bytes), long-running operations (polling) | |
| Webhook signature verification | webhook helpers |
| Hand-written helpers with business rules (fees, formatting, validation) | utils |
| Tests, especially ones that hit a sandbox | test folders |

If an OpenAPI 3.0/3.1 JSON document exists, find it too; it saves most of step 2.

**Check:** every public method of every existing SDK appears in the table.

## 2. Write the definition

Create the project next to (not inside) the old SDK: `mkdir my-sdk && cd my-sdk && sdkloom init`, then replace the
sample.

- **With OpenAPI:** `sdkloom import openapi openapi.json --out sdk/index.ts`. Read every warning it prints; each one
  is a row in the migration log (fix it by hand, or record it as a gap).
- **Without OpenAPI:** write `sdk/index.ts` from the most complete SDK, using
  [references/feature-map.md](references/feature-map.md). Copy doc comments across: they become the docs of every
  language.

Keep the public names users already call: operation names become method names (`getPayment` → `get_payment`,
`GetPayment`), model names become class names. Put the old package names in `sdkloom.config.ts` so the new packages
replace the old ones in place. Keep `version` at the old version; step 6 decides the next one.

**Check:** `sdkloom build` succeeds. Errors name a rule (`SL-T…`, `SL-L…`) or an IR check; fix the definition, do not
work around the generator.

## 3. Move custom behaviour

- Auth, retries, idempotency, user agent, API version: start from a recipe (`sdkloom recipe list`, `sdkloom recipe
  add retry`). A recipe is copied into `sdk/recipes/` as your source; edit it freely.
- Anything else that touches requests: a `middleware()` in TypeScript, inside the subset in
  [spec/subset.md](../../spec/subset.md). The build stops with the rule and line when something is outside it.
- Pure business rules (fees, labels, checks): `logic()` functions, exported by every SDK.
- Behaviour that cannot be expressed in the subset for one language: a native file in `custom/<language>/`
  (`custom/python/middleware.py`, `custom/java/Middlewares.java`, `custom/go/middleware.go`,
  `custom/rust/middleware.rs`, `custom/csharp/Middleware.cs`). This is an escape hatch, not the plan: log it.

**Check:** `sdkloom build` succeeds and no middleware is native unless the log says why.

## 4. Prove behaviour

1. Turn each important behaviour of the old SDK into a scenario (`scenarios/NNNN-name.json`): the call, the request
   that must go out, the response, the result or error. `sdkloom record <operation> --args … --config …` makes one from
   a real sandbox call (secrets masked).
2. Port the old SDK's unit tests to `tests/*.test.ts` with `mockClient()`; they are transpiled to Python and Java.
   Tests that only make sense in one language go to `tests/<language>/` as native tests.
3. Run `sdkloom test` (add `--container` for runtime versions missing on the machine).
4. Against a staging API: `sdkloom contract --base-url https://staging… --config … --args …` checks every read
   operation's real answers fit the definition and lists fields the definition lacks.

**Check:** every column of the matrix is green, and `contract` reports no differences.

## 5. Compare with the old SDK

For each language, list the public API of the old package and the generated one (method names, parameters and
their order, model fields, error classes). Every difference goes into the log under "breaking for users" or "new".
Common ones: positional parameter order in Python and Java, `Optional` accessors in Java, error class names,
pagination helpers that now exist (`listPaymentsAll`).

**Check:** each difference is either removed (by renaming in the definition) or documented.

## 6. Release plan

- Commit `sdkloom.lock.json`; `sdkloom build --check` keeps hand edits out of `generated/`.
- `sdkloom diff` and `sdkloom version` pick the next version per the changes found in step 5 and write
  `migrations/<version>.md` for users; paste the step 5 list into it.
- `sdkloom verify`, then `sdkloom publish --dry-run`, and compare the packages with the old ones (names, files,
  minimum runtimes). Publishing is the author's decision; never run `publish --yes` for them.

## 7. Report what sdkloom is missing

Anything you logged as impossible, worked around natively, or carried over lossy is a gap in sdkloom, and the next
team hits it too. Follow [references/gaps.md](references/gaps.md): decide whether it is a bug, a missing feature or a
subset limit, write a minimal reproduction, check it is not already reported, and open the issue (or a pull request)
for the author. Ask the author before posting anything publicly; their API's details may be private.

## Finish

Give the author: the migration log, the test matrix, the list of user-facing changes and the gap reports (drafted or
filed). State plainly what does not work yet.
