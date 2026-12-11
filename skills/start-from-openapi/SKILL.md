---
name: start-from-openapi
description: Start a new sdkloom SDK project from an OpenAPI 3.x JSON document - try it first, import it with an overlay, build, test and check documentation coverage. Use when someone has an OpenAPI document and wants SDKs in TypeScript, Python, Java, Go, Rust or C#, or asks whether sdkloom can handle their API.
---

# Start an SDK from an OpenAPI document

You are turning an OpenAPI 3.0/3.1 **JSON** document into a sdkloom project: one TypeScript definition (`sdk/index.ts`)
that generates, tests and versions every language. Work in order; each step ends with a check. Do not move on while
it fails. Use `--json` on every command whose output you need to read: the documents are stable (see
`sdkloom contracts --json`).

## 1. Try before changing anything

```sh
sdkloom try openapi.json --targets typescript,python --json
```

It imports, builds and tests in a temporary workspace and changes nothing here. Read `diagnostics`: those with
`lossy: true` are constructs sdkloom approximated or left out (each has a `suggestion`). A YAML document must be
converted to JSON first.

**Check:** the report has `ok: true`, or you can name every lossy diagnostic and decide to keep, narrow or report it.

## 2. Create the project and import

```sh
mkdir acme-sdk && cd acme-sdk && git init
sdkloom init --targets typescript,python,java,go,rust,csharp --empty   # only the languages you ship
sdkloom import openapi ../openapi.json --dry-run --json                # what the import would write
sdkloom import openapi ../openapi.json --overlay sdk/openapi.overlay.json --checklist IMPORT-CHECKLIST.md
```

- Put renames, docs and exclusions in the **overlay** (`sdk/openapi.overlay.json`), never in the generated
  `sdk/index.ts`: a re-import with the same overlay gives the same names. `--tags`, `--operations` and `--models` keep
  a subset.
- Replace the placeholder package names in `sdkloom.config.ts` and fill in `publish` (license, repository, homepage,
  authors).
- Accept a lossy construct only by listing it in the overlay's `acknowledge`; then `--strict` passes.

**Check:** `sdkloom import openapi ../openapi.json --overlay sdk/openapi.overlay.json --force --strict` exits 0.

## 3. Build, document, test

```sh
sdkloom build
sdkloom docs coverage            # doc comments, README install and first call, example coverage per language
sdkloom test                     # scenarios and tests on every tested runtime version (--container for missing ones)
```

- Fill missing docs through the overlay until `sdkloom docs coverage --min 80` passes; undocumented items are listed by
  name.
- Add `docs: { agents: true }` to `sdkloom.config.ts` so every package ships `AGENTS.md` and `llms.txt`.
- Record one real answer per important operation as a scenario (`sdkloom record <operation> --config-file -`), or
  write scenarios by hand (`scenarios/*.json`, see `sdkloom init`'s sample).

**Check:** `sdkloom build --check` and `sdkloom test` pass; `docs coverage` shows every target with README, install and
first call ticked.

## 4. Keep it in step with the document

When the API team publishes a new document: re-import with the same overlay and `--force`, then `sdkloom diff` shows
the API changes per language and the version bump they need. `sdkloom contract --openapi openapi.json --base-url <url>`
checks the live API against the document (drift). Continue with the **add-operation** skill for hand-written
operations and **prepare-release** to ship.

## Finish

Tell the author: which languages build and pass, the documentation percentage, every lossy diagnostic you
acknowledged and why, and what to fill in (`publish`, package names, secrets).
