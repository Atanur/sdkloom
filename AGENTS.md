# Working on sdkloom (for coding agents)

sdkloom generates zero-dependency SDKs for TypeScript, Python, Java, Go, Rust and C# from one TypeScript definition.
Read [CONTRIBUTING.md](CONTRIBUTING.md) first; this file is the short version.

## Rules

- No third-party dependencies in `packages/`, `kits/` or generated SDKs. Node.js built-ins and each language's standard
  library only; the TypeScript compiler is the only dev dependency. (`site/` is a separate project with its own.)
- Test first. Behaviour shared by languages starts as a conformance case or scenario and must pass in all six.
- Generated output is deterministic: no time, randomness, network or environment data.
- Kit code cites its primary source (`@source`, verbatim `@quote`, `@retrieved`).
- Middleware and logic stay inside the subset in [spec/subset.md](spec/subset.md); new constructs get a numbered rule
  and a differential sample.
- Commits: `<type>: <description>` with feat, fix, refactor, docs, test, chore, perf or ci.

## Commands

```sh
npm install
npm run check:pr                           # quick pull request checks (tests changed, typecheck, Node-only unit tests)
npm run verify                             # the full gate: typecheck, tests (80% coverage), kit/spec/conformance checks, examples
node packages/cli/src/main.ts help         # the sdkloom command
node packages/cli/src/main.ts conformance run [--strict] [--container]   # the shared cases on all six targets; skipped and n/a targets are named, --strict fails on skips
node scripts/kit-tests.ts <language>       # one kit's tests (--container for missing runtimes)
cd examples/payments && node ../../packages/cli/src/main.ts test
node packages/cli/src/main.ts contracts --json   # the commands agents may call: argv, arguments, JSON output, exit codes
node scripts/agent-eval.ts --reference           # the agent task set: every reference solution must pass its checks
```

## Where things live

| Path | What |
|---|---|
| `packages/core` | `@sdkloom/core`: the definition API (`sdk`, `t`, `model`, `middleware`, `logic`…) |
| `packages/ir` | the intermediate representation and its validator |
| `packages/transpile` | the TypeScript subset parser, checker and emitters for the six languages |
| `packages/gen-<language>` | the generators |
| `kits/<language>` | runtime code copied into every SDK, with cited sources |
| `packages/cli` | the `sdkloom` command |
| `packages/openapi` | the OpenAPI importer |
| `examples/` | SDKs we build with sdkloom ourselves; `payments` covers most features |
| `skills/` | author skills: `start-from-openapi`, `add-operation`, `prepare-release`, and `migrate-to-sdkloom` (its `references/gaps.md` maps gaps to code) |
| `scripts/agent-tasks/` | the agent task set `scripts/agent-eval.ts` runs; a skill change that breaks a workflow fails it |
