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

Node.js 24 or later. If `npm view sdkloom version` answers, use the npm packages: run `npx sdkloom …` with no install,
or add `sdkloom` and `@sdkloom/core` as dev dependencies of the new project (`npm install --save-dev sdkloom
@sdkloom/core`, or `pnpm add -D`, `yarn add -D`, `bun add -d`); `@sdkloom/core` there gives the editor the types for
`sdk/index.ts`. Otherwise clone sdkloom once and put a small `sdkloom` script on the PATH. Use a script, not a shell
alias: agents run commands in non-interactive shells, where aliases are not set.

```sh
git clone https://github.com/Atanur/sdkloom ~/sdkloom
mkdir -p ~/.local/bin
printf '#!/bin/sh\nexec node "$HOME/sdkloom/packages/cli/src/main.ts" "$@"\n' > ~/.local/bin/sdkloom
chmod +x ~/.local/bin/sdkloom   # make sure ~/.local/bin is on PATH
sdkloom help
```

Either way, a project anywhere on disk can `import … from "@sdkloom/core"`; the command supplies it.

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

Create the project next to (not inside) the old SDK, in a git repository (step 6 compares against git tags):

```sh
mkdir my-sdk && cd my-sdk && git init
sdkloom init --targets typescript,python,java,go,rust,csharp --empty   # list only the languages you ship
```

`--targets` writes `sdkloom.config.ts` with exactly those languages, placeholder package names and a `publish` block;
`--empty` leaves out the sample's scenario and test (it still writes a petstore `sdk/index.ts`: replace it). Then edit
`sdkloom.config.ts`: put the old package coordinates in place of the placeholders and fill in `publish`, for example:

```ts
export default defineConfig({
  name: "acme",
  version: "2.4.0",                       // the old SDK's version; step 6 picks the next one
  source: "sdk/index.ts",
  targets: {
    typescript: { package: "@acme/sdk" },
    python: { package: "acme", module: "acme" },
    java: { package: "com.acme.sdk", groupId: "com.acme", artifactId: "acme-java" },  // set both: they are not derived
    go: { module: "github.com/acme/acme-go/v2" },   // keep a /vN suffix if the old module has one
    rust: { crate: "acme" },
    csharp: { package: "Acme" },
  },
  publish: { license: "MIT", homepage: "https://acme.dev", repository: "https://github.com/acme/sdk", authors: ["Acme"] },
});
```

Then write the definition:

- **With OpenAPI:** `sdkloom import openapi openapi.json --out sdk/index.ts`. Read every warning it prints; each one
  is a row in the migration log (fix it by hand, or record it as a gap).
- **Without OpenAPI:** write `sdk/index.ts` from the most complete SDK, using
  [references/feature-map.md](references/feature-map.md). Copy doc comments across: they become the docs of every
  language.

Keep the public names users already call: operation names become method names (`getPayment` → `get_payment`,
`GetPayment`), model names become class names. Field names are also the JSON names on the wire (sdkloom has no
separate wire name yet), so a TypeScript SDK that exposed `replyTo` for `reply_to` changes for its users: log it. Put the old package names in `sdkloom.config.ts` so the new packages
replace the old ones in place. Keep `version` at the old version; step 6 decides the next one.

**Check:** `sdkloom build` succeeds. Errors name a rule (`SL-T…`, `SL-L…`) or an IR check; fix the definition, do not
work around the generator.

## 3. Move custom behaviour

- Auth, retries, idempotency, user agent, API version: start from a recipe (`sdkloom recipe list`, `sdkloom recipe
  add retry`). A recipe is copied into `sdk/recipes/` as your source; edit it freely. Its `config` field names become
  client options in every SDK, so rename them to what the old SDK called them (a recipe's `token` → your `apiKey`),
  and change the `userAgent` recipe's product name if the old SDKs sent a different one.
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
   a real sandbox call (secrets masked). The format, by example ([examples/payments/scenarios](../../examples/payments/scenarios)):

   ```json
   {
     "id": "0002-payment-not-found",
     "name": "getPayment turns a 404 into PaymentNotFound",
     "level": "MUST",
     "config": { "apiKey": "sk_test" },
     "call": { "op": "getPayment", "args": { "id": "pay/unknown" } },
     "expectRequest": { "method": "GET", "path": "/payments/pay%2Funknown?expand=true" },
     "respond": { "status": 404, "json": { "code": "not_found" } },
     "expect": { "error": "PaymentNotFound" }
   }
   ```

   `expect` is `{ "wire": <result as JSON> }`, `{ "decoded": <result under the SDK's field names> }`, both, or
   `{ "error": "<ErrorName>" }`; `equals` is the older name of `wire`. `wire` is the result re-encoded under the API's names
   (`reply_to`), `decoded` is what the SDK's user sees (`replyTo`; reported by the TypeScript SDK, `n/a` elsewhere). An operation without `returns` gives
   `"wire": null`. The query string is part of `expectRequest.path`. Fields the server sends that the definition does
   not declare are kept in the result, so put them in `wire`. A scenario is the same for every language:
   it cannot expect a value that differs per language, such as a User-Agent with the language in it.
2. Port the old SDK's unit tests to `tests/*.test.ts` with `mockClient()` from
   `../generated/typescript/src/testing.ts`; they are transpiled to Python, Java, Go, Rust and C#. A test that uses something
   outside the test subset ([spec/subset.md](../../spec/subset.md#tests-v0)) still runs in TypeScript and is skipped for
   the language that cannot express it, with the rule and line. Tests that only make sense in one language go to `tests/<language>/` as native tests.
3. Run `sdkloom test` (add `--container` for runtime versions missing on the machine).
4. Against a staging API: `sdkloom contract --base-url https://staging… --config … --args …` checks every read
   operation's real answers fit the definition and lists fields the definition lacks.

**Check:** every column of the matrix is green, and `contract` reports no differences.

## 5. Compare with the old SDK

For each language, compare the public API of the old package with the generated one. Run, from the new project,
once per language you ship, with the path to the old SDK's sources (a directory, or one file):

```sh
sdkloom compare typescript ../old-sdk-ts
sdkloom compare python ../old-sdk-py
sdkloom compare java ../old-sdk-java --strict   # --strict exits 1 if the old SDK has a method the new one lacks
```

It builds in memory and prints, per language: methods only in the old SDK (would break users), possible renames
(similar names; `getPayment`, `get_payment`, `GetPayment` and `GetPaymentAsync` count as the same name), methods only
in the new SDK, and methods whose parameter count differs. The extractor is a documented heuristic, not a parser:
it reads public methods and functions only, ignores tests, `node_modules` and the generated runtime directories, and
does not see fields, model properties, constructors, error classes or parameter order. Check those by hand, and read
the old SDK for anything the command could not see (the command fails when it finds no public methods at all).
Every difference goes into the log under "breaking for users" or "new". Common ones: positional parameter order in
Python and Java, `Optional` accessors in Java, error class names, pagination helpers that now exist (`listPaymentsAll`).
Fix a rename in the definition (operation names become method names) rather than documenting it, when you can.

**Check:** each difference is either removed (by renaming in the definition) or documented.

## 6. Release plan

- Commit the project, including `sdkloom.lock.json` and `api.json`, and tag it with the old version (`git tag
  v2.4.0`): `sdkloom diff` compares against the last tag's `api.json`. `sdkloom build --check` keeps hand edits out of
  `generated/`.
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
