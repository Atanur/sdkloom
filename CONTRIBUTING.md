# Contributing to sdkloom

Thank you for helping. sdkloom's goal is to give SDK authors the best possible environment while keeping the system simple.

## Principles

- **Zero third-party dependencies.** Packages use only Node.js built-ins; generated SDKs use only each language's standard library. The only dev dependency is the TypeScript compiler, used for type checking.
- **Test first.** Write a failing test, make it pass, then refactor. Behaviour shared across languages starts as a conformance case.
- **Deterministic output.** No time, randomness, network or environment data in generated files. The same inputs must give byte-identical output.
- **Primitives, not features.** Prefer one small building block over a built-in feature.
- **Cite primary sources.** Every kit block names official documentation and quotes it verbatim.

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
types/                 minimal declarations for the Node.js built-ins we use
```

## Commits

Use `<type>: <description>` with one of: `feat`, `fix`, `refactor`, `docs`, `test`, `chore`, `perf`, `ci`.

## Adding a kit block

1. Write the failing test in the kit's `tests/` directory.
2. Find the primary source; record `@source`, a verbatim `@quote` and `@retrieved`.
3. Write the block between `@block` and `@end` with `@summary`, `@versions`, `@tests` and `@requirement`.
4. Run `npm run verify`.
