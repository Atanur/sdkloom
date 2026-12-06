# When sdkloom is missing something

A migration that needs a native workaround, loses information, or cannot express a feature has found a gap. Report
it: sdkloom grows from exactly these reports. Ask the SDK author before posting; issues are public, so describe the
API generically (rename operations and fields, remove hosts, never paste credentials or customer data).

## 1. Classify

| You saw | Kind | Where it lives in sdkloom |
|---|---|---|
| The build fails on a valid definition, or a generated SDK does the wrong thing | **bug** | the generator (`packages/gen-<language>`) or kit (`kits/<language>`) |
| Two languages give different results for the same scenario | **bug** (conformance) | kit, transpiler (`packages/transpile`) |
| A middleware is rejected with `SL-T…`/`SL-L…` but the behaviour is reasonable | **subset limit** | `spec/subset.md`, `packages/transpile` |
| `import openapi` warns or drops something the document says clearly | **importer gap** | `packages/openapi` |
| The API has a feature the definition cannot describe (HEAD, cookies, recursive models…) | **missing feature** | `packages/core`, `packages/ir`, every generator |
| A runtime version your users need is not covered | **platform gap** | `kits/<language>`, `docs` on versions |
| Release, versioning or packaging does not fit your process | **tooling gap** | `packages/cli`, `packages/packager`, `packages/differ` |

## 2. Reduce it

Write the smallest definition that shows the gap: one model, one operation, a scenario if behaviour is involved.
Run it with the current sdkloom (`git pull` in the clone first). Note the exact command and output.

## 3. Check it is new

Search the issues: `gh issue list -R Atanur/sdkloom --search "<keywords>" --state all`. Also read the "Not
available yet" list in [feature-map.md](feature-map.md). If an issue exists, add your case to it (a second real use
is valuable) instead of opening another.

## 4. Open the issue

Use the **SDK gap** template (`gh issue create -R Atanur/sdkloom --template "SDK gap"`, or the web form). Fill in:
the kind from step 1, what the existing SDK does, the minimal definition, what sdkloom did, what you expected, and
the workaround you used (native `custom/` file, `t.bytes()` body, dropped field). Workarounds tell maintainers how
urgent it is.

## 5. Or fix it

If the author wants to contribute the fix, follow [CONTRIBUTING.md](../../../CONTRIBUTING.md). The short version:

1. Write the failing test first: a conformance case in `conformance/` for behaviour shared by languages, a unit test
   in the package otherwise.
2. Change every language, not one: a feature is done when the scenario passes in all six (`sdkloom test --container`).
3. Kit code cites its primary source (`@source`, verbatim `@quote`); generated SDKs use only the standard library.
4. Subset changes add a numbered rule in `spec/subset.md` and a differential sample that runs in all six languages.
5. `npm run verify` must pass. Commit as `feat: …` or `fix: …`.

Link the pull request to the issue, and keep the migration's workaround until a release contains the fix.
