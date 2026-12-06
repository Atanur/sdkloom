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

Coding agents: see [AGENTS.md](AGENTS.md).

## Setup

Requirements: Node.js 24 or newer.

```sh
npm install
npm run verify
```

`npm run verify` is the single gate (there is no CI service). It runs, in order: type checking, tests with an 80% coverage threshold, `sdkloom kit check` on the example kit, `sdkloom spec check` and `sdkloom conformance check`.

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
skills/                agent skills (migrate-to-sdkloom)
site/                  the website (separate Astro project with its own dependencies)
types/                 minimal declarations for the Node.js built-ins we use
```

## Commits

Use `<type>: <description>` with one of: `feat`, `fix`, `refactor`, `docs`, `test`, `chore`, `perf`, `ci`.

## Adding a kit block

1. Write the failing test in the kit's `tests/` directory.
2. Find the primary source; record `@source`, a verbatim `@quote` and `@retrieved`.
3. Write the block between `@block` and `@end` with `@summary`, `@versions`, `@tests` and `@requirement`.
4. Run `npm run verify`.

## Reporting a gap

Moving a real SDK is the best test sdkloom gets. When something cannot be expressed, needs a native `custom/` file,
or comes out different between languages, open an issue with the **SDK gap** template: the smallest definition that
shows it, the command and output, and the workaround you used. [skills/migrate-to-sdkloom/references/gaps.md](skills/migrate-to-sdkloom/references/gaps.md)
says where each kind of gap lives in the code. A fix is done when its scenario passes in every language.

## Releasing sdkloom

sdkloom ships as two npm packages: `sdkloom` (the command) and `@sdkloom/core` (the definition API, with its types).
`node scripts/pack-npm.ts` writes both to `dist-npm/`: the sources as JavaScript (Node does not strip types inside
`node_modules`) in the repository's layout, so the command's resolve hook (`packages/cli/src/resolve-core.ts`) maps
`./x.ts` and `@sdkloom/<package>` imports inside the package. `npm run verify` installs both tarballs offline and runs
`init`, `build` and `test` through the installed bin.

```sh
npm run verify
npm run pack:npm                                                   # from the repository root
npm publish ./dist-npm/sdkloom-core-<version>.tgz --access public   # first: sdkloom depends on it
npm publish ./dist-npm/sdkloom-<version>.tgz
cd site && SDKLOOM_ON_NPM=1 npm run deploy                         # the site shows the npm install commands
```

The version is `SDKLOOM_VERSION` in `packages/cli/src/kits.ts`.
