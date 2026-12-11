---
name: prepare-release
description: Prepare and ship a release of SDKs built with sdkloom - version, verify, readiness and provenance, CI workflow, publishing to every registry, and finishing a release that failed half-way. Use when someone asks to release, publish, tag or version an sdkloom project, or when a publish failed on some registries.
---

# Prepare a release of an sdkloom project

A published version can never be replaced on npm, PyPI, Maven Central, crates.io, NuGet or the Go proxy. Everything
here exists so the first upload is right, and so a half-done release is finished, not restarted.

## 1. Pick the version

```sh
sdkloom diff --json            # API changes since the last release tag and the bump they need
sdkloom version                # sets the next version, writes CHANGELOG.md and the migration guide
```

Never lower the bump `diff` asks for. In a workspace, add `--sdk <name>`; tags are `<sdk>/v<version>`.

## 2. Verify

```sh
sdkloom verify                 # build --check, tests (under sdkloom.gate.json if present), version, policy, packaging
sdkloom release check          # blockers with fixes, evidence, registries, provenance; exits 1 on a blocker
```

Fix every `✗` line with the command after `→`. Warnings (a missing token here, no gate policy) do not block, but say
them to the author. `--json` on both gives stable documents: read `checks[].id`, `status` and `fix`.

**Provenance:** report the `provenance` section as it is. `none` means none; do not describe the release as attested
or signed unless the report says `attested` or `signed`.

## 3. Release from CI (recommended)

```sh
sdkloom ci github --provenance   # writes .github/workflows/sdkloom-release.yml
```

The workflow runs on the author's runners: verify, release check, publish --dry-run, attestation of `dist/` artifacts
with the job's OIDC identity, then `publish --yes`, keeping `dist/publish-state.json` as an artifact. Tell the author
which repository secrets to add (the command lists them). Then commit, tag `v<version>` and push the tag.

To publish by hand instead: `sdkloom publish --dry-run` (inspect `dist/`), then `sdkloom publish --yes` with the tokens
in the environment. Only run `--yes` when the author has asked for the upload.

## 4. When a release fails half-way

1. `sdkloom release check` shows `publish.partial`: which registries accepted the version, which failed (with the
   registry's answer) or were never tried, and the exact command to finish, e.g. `sdkloom publish --yes --target python`.
2. Fix the cause (token, metadata, a name the registry refused). Do **not** bump the version to retry.
3. Run the command it gave. `publish` skips every target `dist/publish-state.json` records as published, so repeating
   it is safe. Never delete that file during a release.
4. `sdkloom release check` again: the blocker is gone when every registry has the version.

## Finish

Report the version, the registries and what each accepted (with URLs from the evidence), the provenance status per
target, and any warning left.
