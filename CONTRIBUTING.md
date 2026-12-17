# Contributing to sdkloom

Thank you for helping. sdkloom's goal is to give SDK authors the best possible environment while keeping the system simple.

## Principles

- **Zero third-party dependencies.** Packages use only Node.js built-ins; generated SDKs use only each language's standard library. The only dev dependency is the TypeScript compiler, used for type checking.
- **Test first.** Write a failing test, make it pass, then refactor. Behaviour shared across languages starts as a conformance case.
- **Deterministic output.** No time, randomness, network or environment data in generated files. The same inputs must give byte-identical output.
- **Primitives, not features.** Prefer one small building block over a built-in feature.
- **Cite primary sources.** Every kit block names official documentation and quotes it verbatim.

## Where to start

- Issues labelled [`good first issue`](https://github.com/Atanur/sdkloom/labels/good%20first%20issue) and
  [`help wanted`](https://github.com/Atanur/sdkloom/labels/help%20wanted).
- Issues labelled [`gap`](https://github.com/Atanur/sdkloom/labels/gap): things a real SDK migration needed and
  sdkloom cannot do yet.
- Move an SDK you know with [skills/migrate-to-sdkloom](skills/migrate-to-sdkloom/SKILL.md) and report what breaks.

Coding agents: see [AGENTS.md](AGENTS.md). Questions, and what is supported: [SUPPORT.md](SUPPORT.md).

## Setup

Requirements: Node.js 24 or newer.

```sh
npm ci
```

`npm run verify` is the full local gate. It includes type checking, tests with an 80% coverage threshold, `sdkloom kit check` on the example kit, `sdkloom spec check` and `sdkloom conformance check` (it also checks the skeleton in `kits/template`).

## Website

The site in `site/` has its own README: build commands, the optional Search Console and Bing verification tags
(`SDKLOOM_GOOGLE_SITE_VERIFICATION`, `SDKLOOM_BING_SITE_VERIFICATION`, set when deploying) and how sitemap dates are
derived: see [site/README.md](site/README.md).

## Layout

```
packages/kit/          kit block parser and checker, version ranges and policies
packages/codegen/      code writer, file trees, lock files, capability tables
packages/ir/           intermediate representation and its validator
packages/spec/         numbered requirements and link checks
packages/conformance/  conformance case validation and result matrix
packages/cli/          the sdkloom command
kits/                  language kits and the allowed primary sources
spec/                  requirements and specifications
conformance/           language-neutral conformance cases
examples/              examples we build with sdkloom ourselves
skills/                agent skills (start-from-openapi, add-operation, prepare-release, migrate-to-sdkloom)
site/                  the website (separate Astro project with its own dependencies)
types/                 minimal declarations for the Node.js built-ins we use
```

## Pull requests

1. Open or pick an issue first for anything bigger than a small fix, so the approach can be agreed on.
2. Write the failing test, then the change (see "Where tests go").
3. Run `npm run check:pr`: it checks that code changes come with tests, typechecks, and runs the unit tests that need
   only Node.js, in about a minute. Run it after committing because it compares `HEAD` with `origin/main`.
4. Run `npm audit --audit-level=high` from the repository root. It needs registry access. Resolve high or critical findings before merging.
5. Run `npm run verify` if you have the toolchains; otherwise say so in the pull request and a maintainer runs it
   before merging. It builds and tests every example in all six languages on every supported runtime.
6. Record the local results and any skipped checks in the pull request template, including `Fixes #<issue>`.

GitHub runs no checks or weekly scans. We dropped CodeQL and the hosted Linux, macOS and Windows matrix.
For platform-specific changes, run the quick checks on the affected OS and report which systems you tested.

A pull request that changes code under `packages/*/src`, `kits/*/src` or `scripts/` without changing any test fails
the check. When no test can apply (a comment, a log message), a maintainer adds the `no-tests-needed` label.
Then run `SDKLOOM_NO_TESTS_NEEDED=1 npm run check:pr` locally to skip only the test-change check.

## Where tests go

| Change | Test |
|---|---|
| A package (`packages/<name>/src`) | `packages/<name>/test/*.test.ts` (node:test) |
| The `sdkloom` command | `packages/cli/test/*.test.ts`, driving `run([...])` on a temporary project |
| Behaviour every generated SDK shares | a conformance case in `conformance/`, or a scenario in `examples/*/scenarios/` |
| A kit block (`kits/<lang>/src`) | the kit's `tests/` directory, named in the block's `@tests` |
| The middleware subset or transpiler | `packages/transpile/test/`, plus a differential sample that runs in all six languages |
| A script (`scripts/*.ts`) | `scripts/*.test.ts` |
| A skill (`skills/*/SKILL.md`) or a workflow agents rely on | a task in `scripts/agent-tasks/tasks.json` (`node scripts/agent-eval.ts --reference`) |

## Commits

Use `<type>: <description>` with one of: `feat`, `fix`, `refactor`, `docs`, `test`, `chore`, `perf`, `ci`.

## Adding a kit block

1. Write the failing test in the kit's `tests/` directory.
2. Find the primary source; record `@source`, a verbatim `@quote` and `@retrieved`.
3. Write the block between `@block` and `@end` with `@summary`, `@versions`, `@tests` and `@requirement`.
4. Run `npm audit --audit-level=high` from the repository root. It needs registry access. Resolve high or critical findings before merging.
5. Run `npm run verify`.

## Adding a language

A new language is a kit, a generator, a CLI language module and a transpiler emitter. [kits/README.md](kits/README.md)
walks through the kit format, the interfaces each part must implement and the conformance requirements, and
[kits/template](kits/template) is a checked skeleton to copy.

## Reporting a gap

Moving a real SDK is the best test sdkloom gets. When something cannot be expressed, needs a native `custom/` file,
or comes out different between languages, open an issue with the **SDK gap** template: the smallest definition that
shows it, the command and output, and the workaround you used. [skills/migrate-to-sdkloom/references/gaps.md](skills/migrate-to-sdkloom/references/gaps.md)
says where each kind of gap lives in the code. A fix is done when its scenario passes in every language.

## Releasing sdkloom

What a release number promises (breaking changes, deprecation, security fixes) is in [SUPPORT.md](SUPPORT.md#versions-and-support).
Releases are made by hand, from a maintainer's machine, with one command:

```sh
npm run release -- minor --dry-run   # the next version, its changelog, quick checks and the tarballs; changes nothing
npm run release -- minor             # or patch, major, or an exact version such as 0.3.0
```

It checks that `main` is clean and the same as `origin/main` and that you are logged in to npm and `gh`; bumps
`SDKLOOM_VERSION` (`packages/cli/src/kits.ts`), the plugin version and `CHANGELOG.md` (from the conventional commit
subjects since the last tag); rebuilds the examples; runs `npm run verify`; commits `chore: release vX.Y.Z` and tags it;
packs and publishes `@sdkloom/core`, then `sdkloom` (npm asks you to confirm in the browser); pushes `main` and the tag;
creates the GitHub release; and deploys the website. If a step fails (`npm run verify`, a declined login, the
network), run the same command again: it continues from where it stopped, whether that was after the version bump
(only the bump's files are changed), after the release commit, or after the tag. `--dry-run` says which step it would
continue from. npm asks for the browser confirmation interactively, so run it in a terminal, not from a script.

The packages come from `scripts/pack-npm.ts`: the sources as JavaScript (Node does not strip types inside
`node_modules`) in the repository's layout, so the command's resolve hook (`packages/cli/src/resolve-core.ts`) maps
`./x.ts` and `@sdkloom/<package>` imports inside the package. `npm run verify` installs both tarballs offline and runs
`init`, `build` and `test` through the installed bin.
