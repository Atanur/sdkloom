# Language kits

A **kit** is the runtime code sdkloom copies into every generated SDK of one language (HTTP transport, JSON, pagination,
retries' clock, test mocks…), with every block citing the official documentation it follows. This page explains the kit
format and what it takes to add a new language. For the rules of contributing, see [CONTRIBUTING.md](../CONTRIBUTING.md).

## How a new language gets in

There is no plugin loader: the six languages are a closed list in the code, and a new language lands as a pull request
that touches the places below. Open an issue first (the **Feature** form) so the approach and the language's version
policy can be agreed on; a language is done when the scenario suite passes in it like in the other six.

Start from the skeleton: copy [kits/template](template) to `kits/<language>`. It is a complete, checked kit with one
example block; [examples/kits/sample](../examples/kits/sample) is a second, smaller one that `npm run verify` also
checks. Neither is a language: kits are found by language name (`kits/<language>`, see `KITS_DIR` in
`packages/cli/src/kits.ts`), so `template` and `sample` are never loaded into a build.

## Contributing a community kit

A community kit is how a seventh language gets in: someone who knows the language builds the kit, and the maintainers
review it against the same bar as the six built-in ones. Demand decides the order, so first open an issue (the
**Feature** form) naming the language, the versions your users run, the registry, and the SDKs you would generate with
it; a language with real users waiting is reviewed first.

1. **Start from the template.** `sdkloom kit init kits/<language>` copies [kits/template](template) and sets
   `name` and `language` in `kit.json`; it tells you when `kit check` cannot read the language yet (add its comment
   prefix and extensions to the table in `packages/cli/src/commands/kit-check.ts`).
2. **Replace the skeleton.** Write the runtime blocks (section 1), each citing a primary source on
   [allowed-sources.json](allowed-sources.json), with tests in `tests/`. Nothing of the template may remain: its
   synthetic `docs.example.org` sources and `TEMPLATE-EXAMPLE-001` requirement are flagged.
3. **Check where you stand.** `sdkloom kit ready kits/<language>` prints a checklist: the kit's layout (`LAYOUT001`
   kit.json, `LAYOUT002` versions.json, `LAYOUT003` runtime files, `LAYOUT004` tests, `LAYOUT005` a file without a
   block, `LAYOUT006` template content, `LAYOUT007` a manifest still named `template`), whether `kit check` passes,
   and, inside a checkout of sdkloom, whether the generator, CLI language module, transpiler emitter, `Language` type
   and kit tests from sections 2 to 4 exist. `--json` prints the same for scripts.
4. **Open the pull request** when `kit ready` is all ticks and the conformance bar in section 5 is met, with
   `npm run verify` green (or say which toolchains you could not run). A kit can land before its generator as a draft
   pull request, so the blocks and sources get reviewed early.

Keep the kit dependency-free like the others: the language's standard library only, in the kit and in every SDK it
produces.

## 1. The kit

```
kits/<language>/
  kit.json         { "name", "language", "version", "supports" }
  versions.json    which versions are supported and tested
  src/             runtime files, with blocks
  tests/           the kit's own tests (not shipped into SDKs)
```

`kit.json` fields are all strings: `name` (usually the language), `language` (a key of the table in
`packages/cli/src/commands/kit-check.ts`: it gives the comment prefix and file extensions `kit check` reads, so add
yours there), `version` (the kit's version, recorded in `sdkloom.lock.json`) and `supports` (a version range such as
`">=1.18"` that every block together must cover).

`versions.json` (checked by `checkVersionPolicy` in `packages/kit/src/version-policy.ts`):

- `default`: `{ "range", "test": [oldest, newest], "strategies"?, "exclude"? }`. `test` lists the versions
  `sdkloom test` runs every scenario on, and each must lie inside `range`.
- `variants`: older lines offered as opt-in packages (Java's `jdk8`, Python's `py27`); each has the same fields, its own
  `range` (not overlapping the default's), and `exclude` names runtime files and their tests it leaves out.
- `strategies`: name-value pairs the generator reads, such as `"transport": "UrlConnectionTransport"`.
- `notes`: per version, `{ "text", "source" }`, shown by `sdkloom doctor` (for example end of life). They inform only;
  sdkloom never drops a version for being end of life.

### Blocks

A block is a unit of runtime code with its provenance, written in comments of the language:

```text
# @block       http.build_query         id, unique per range of versions
# @summary     one sentence
# @versions    >=3.8                    the versions this block is for; blocks with one id must not overlap
# @strategy    urllib-parse             optional; names the technique when a block has alternatives per version
# @source      [1] https://…            official documentation (https, host on the allow-list); [n] may repeat
# @quote       [1] "verbatim text"      one per source: the words the block relies on
# @retrieved   2026-12-05               when the page was read (a real YYYY-MM-DD date)
# @tests       tests/test_query.py::BuildQueryTests    a file in the kit; text after :: is not checked
# @requirement SDKL-HTTP-001            a requirement in spec/requirements; may repeat
# @security    optional note            parsed and kept; not checked
# @since-kit   0.2.0                    optional; parsed and kept; not checked
# @deprecated  optional note            optional; parsed and kept; not checked
… the code …
# @end
```

Metadata lines must come before the first line of code; `@end` closes the block; blocks do not nest. Version ranges are
the ones `packages/kit/src/version-range.ts` reads (`>=3.8`, `>=2.7 <3`). Where the language needs different code for
different versions, write several blocks with the same id and non-overlapping `@versions` that together cover `supports`.

Allowed sources are listed in [allowed-sources.json](allowed-sources.json): official documentation, language
specifications and RFCs. Add a domain there in the same pull request if your language's documentation is missing, and
say why it is the primary source. Never invent a quote: it must appear on the page, and a maintainer re-checks it with
`sdkloom kit sources <dir> --verify`.

### Checking a kit

```sh
node packages/cli/src/main.ts kit check kits/<language>      # what the schema and the blocks must satisfy
node packages/cli/src/main.ts kit sources kits/<language>    # the cited pages; add --verify to fetch them and compare every quote
```

`kit check` reports `KIT001` a missing tag, `KIT002` an invalid `@versions`, `KIT003` a source off the allow-list,
`KIT004` a source without a quote, `KIT005` a quote without a source, `KIT006` a bad `@retrieved` date, `KIT007` a test
that does not exist, `KIT008` overlapping ranges for one id, `KIT009` supported versions no block covers, `KIT011` a
repeated source number, `KIT012` a source that is not an https URL, `KIT013` an invalid `supports` range, and the
`versions.json` problems. It does not require particular block ids, so follow the ids of an existing kit
(`kits/go/src`: `http.request`, `http.response`, `http.url`, `http.multipart`, `client.call`, `errors.api_error`,
`pagination.iterate`, `webhooks.verify`, `testing.mock_transport`, `models.decode`…) to give your SDKs the same
capabilities. `kit check` does not fetch anything; only `kit sources --verify` does.

Add `@requirement` tags in your tests as the other kits do: `sdkloom spec check` links them to
[spec/requirements](../spec/requirements) and requires a stable requirement to be tested in at least two kits.

## 2. The generator package

`packages/gen-<language>` is a workspace package (copy `packages/gen-go`: a `package.json` that depends on
`@sdkloom/codegen`, `@sdkloom/ir`, `@sdkloom/kit` and `@sdkloom/transpile`, and `src/index.ts`). There is no formal
interface class, but the CLI expects the same three things from every generator (see `packages/gen-go/src/index.ts`):

- `generate<Language>(input)`: takes the IR (`@sdkloom/ir`), the loaded kit (`{ name, version, supports, files }`), the
  package coordinates, the versions (`version`, `sdkloomVersion`), `source`, the TypeScript source of each middleware and
  logic function, and the text of the author's native middleware file; returns
  `{ files: FileTree, trace, blocks }`. `files` is the whole SDK as a path-to-text map (`FileTree` from
  `@sdkloom/codegen`); `trace` says for each output path where it came from (`block:<id>`, `ir:operations.<name>`);
  `blocks` lists each kit block with its id, versions and code, for the lock file. Output must be deterministic:
  no time, randomness, network or environment data.
- the kit is vendored, not linked: copy each kit file into the SDK, replacing each block's metadata with a generated
  doc comment (summary, supported versions, sources, quotes, retrieved date, and the block's id and hash), as
  `vendor()` in `packages/gen-go/src/generate.ts` does.
- `emitHarness(...)` (compiled languages): a small program in your language, generated for the SDK, that reads a plan
  from stdin and prints observations to stdout (section 4).

The generator emits client, models, errors, middleware, logic functions, webhook verification and test mocks from the
IR. `payments` in [examples](../examples) uses nearly every feature; build it for your language early.

## 3. Wiring the CLI

`packages/cli/src/languages/<language>.ts` exports a `LanguageModule` (`packages/cli/src/languages/types.ts`), listed in
`LANGUAGE_MODULES` in `languages/index.ts`:

| Member | What it does |
|---|---|
| `language` | the `Language` name |
| `toolchain` | a `ToolchainSpec`: how to find the language's tool per version (`variable` such as `SDKLOOM_GO`, `versionArgs`, `parseVersion`, `candidates`, `executable`), the `fallback` command, and the official container `image(version)` and `tool` for `--container` |
| `build(context)` | returns the `TargetBuild`s (default target and variants) from the config's target, the IR and the middleware sources, using `loadKit`, `lockOf` and your generator |
| `observe(column, scenarios)` | runs scenarios on one installed runtime and returns an `Observation` per scenario id |
| `roundTrip(column, samples)` | runs schema round-trips (decode then encode) and returns a `CallOutcome` per sample |
| `authorTests(suite)` | runs the author's native tests and the transpiled `tests/*.test.ts` on every runtime; returns whether all passed |
| `testFile` | a regular expression matching native test files, for the API coverage report |
| `pack(project, target, metadata, workspace)` | the registry artifact (`@sdkloom/packager` has npm, wheel, Maven, crate, NuGet and Go module builders), its `Upload` and the package URL for the SBOM |

Also add the language to: the `Language` type in `packages/cli/src/kits.ts` and the `targets` of the config
(`Targets` in `packages/core/src/config.ts`, read by `packages/cli/src/project.ts`); the kit-check language table;
`INIT_TARGETS` and `TARGET_LINES` in `packages/cli/src/templates.ts`; the surface extractor used by `sdkloom compare`
(`packages/cli/src/surface/`); the API differ (`packages/differ`) for per-language breaking-change rules; `kit-tests.ts`
and `verify.ts` in `scripts/` to run the kit's own tests on every tested version; and the README, SUPPORT.md and
the language's page on the website.

## 4. The middleware and logic emitter, and the harness

Middleware, logic functions and tests are written once in a TypeScript subset ([spec/subset.md](../spec/subset.md)) and
transpiled. Add `packages/transpile/src/emit-<language>.ts` exporting `emit<Language>(checked, logicName)` that turns a
checked function (`Checked`, produced by `checkMiddleware` and `checkLogic`) into code, add the language to the
`Target` type and to `emit()` in `packages/transpile/src/transpile.ts`, and add the test emitter to
`TestTarget` in `packages/transpile/src/tests/translate.ts`. The differential tests in `packages/transpile/test` run
every sample in each language and require identical results, so add yours there.

The scenario harness is how every language is shown to behave the same. For each scenario
(`examples/*/scenarios/*.json`), a local server on `127.0.0.1` answers with the scenario's `respond`; the SDK makes the
call (`call.op`, `call.args`, `config`); the harness reports what the server received (`method`, `url`, lower-case
`headers`, `body`) and the outcome (`{ ok: true, value }` or `{ ok: false, error, message }`). The interfaces are
`Scenario`, `Observation` and `CallOutcome` in `packages/cli/src/scenarios.ts`, and `harnessCase()` is the plan the
generated harnesses read (`{ id, op, args, all, wait, config, answers }`, or a `webhook` or `logic` case). The harness
must handle pagination (`all`), polling (`wait`), event streams, webhook verification and logic cases like the others
(see `packages/gen-go/src/emit-harness.ts`).

## 5. Conformance: when it is done

A language is complete when, from a clean checkout:

- `sdkloom kit check kits/<language>` reports no issues, and `kit sources --verify` finds every quote;
- the kit's own tests pass on every version in `versions.json` (`node scripts/kit-tests.ts <language>`);
- the example projects build with your target and **every scenario passes** on the oldest and newest tested version,
  in the same `sdkloom test` matrix as the other languages (`examples/payments` must be green);
- `sdkloom build --check`, `sdkloom spec check` and `sdkloom conformance check` pass, and the transpiler's differential
  tests give identical results;
- `npm run verify` passes, with no third-party dependency added anywhere.

Questions while building: [SUPPORT.md](../SUPPORT.md).
