<!-- Thanks for contributing! The checklist below is what every pull request needs; see CONTRIBUTING.md. -->

**What changes, and why**

Fixes #

**Tests**

<!-- Which tests did you add or change? Every behaviour change comes with a test: a unit test in packages/<name>/test,
a kit test, a conformance case, or a scenario in examples/*/scenarios. A pull request that changes code without
changing any test fails the local `npm run check:pr` check. -->

- [ ] I added or updated tests for this change (or a maintainer labelled it `no-tests-needed`)
- [ ] `npm run check:pr` passes (typecheck, test check, unit tests; about a minute)
- [ ] `npm audit --audit-level=high` passes at the repository root
- [ ] `npm run verify` passes, if you have the toolchains (a maintainer runs it before merging otherwise)
- [ ] Behaviour shared by languages has a scenario or conformance case that passes in every language it affects
- [ ] No new third-party dependency (outside `site/`), and code comments are in English
