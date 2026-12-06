# Support

How to get help with sdkloom, and what is supported.

## Where to ask

- **Questions and ideas:** [GitHub Discussions](https://github.com/Atanur/sdkloom/discussions). Usage questions, "how do I
  express this API", and design ideas belong here.
- **Bugs:** [open an issue](https://github.com/Atanur/sdkloom/issues/new/choose) with the **Bug** form: a minimal reproduction, the
  command and its output, the sdkloom version, and the languages and runtime versions affected.
- **Something sdkloom cannot express** (a move from an existing SDK needed a native `custom/` file, or a language behaves
  differently): the **SDK gap** form.
- **Feature requests:** the **Feature** form.
- **Security problems:** do not open an issue. See [SECURITY.md](SECURITY.md).
- **Conduct problems:** see [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

Documentation is at [sdkloom.atanur.dev](https://sdkloom.atanur.dev); contributing is described in
[CONTRIBUTING.md](CONTRIBUTING.md). sdkloom is maintained in the open without a paid support service, so answers come
on a best-effort basis.

## What the sdkloom command needs

The `sdkloom` command needs **Node.js 24 or later**. The generated SDKs do not: they need only the runtimes below.
The other toolchains (Python, a JDK, Go, Rust, .NET) are needed only to run `sdkloom test` for that language; nothing is
downloaded, and `sdkloom test --container` can run a missing version in its official image when a container engine
answers.

## Supported runtimes of generated SDKs

Each generated SDK supports a range of its language's versions and `sdkloom test` runs every scenario on the oldest and
the newest version listed under "Tested". The ranges and tested versions come from each kit's `versions.json`
([kits/](kits/)).

| Language | Supported | Tested (oldest, newest) | Opt-in variant |
|---|---|---|---|
| TypeScript | Node.js 18 or later (web-standard APIs only) | 18, 24 | none |
| Python | 3.8 or later | 3.8, 3.15 | `py27`: Python 2.7 (2.7.9 or later), package `<name>-py27` |
| Java | 11 or later | 11, 21 | `jdk8`: Java 8, package `<name>-jdk8` |
| Go | 1.18 or later | 1.18, 1.26 | none |
| Rust | 1.70 or later | 1.70, 1.99 | none |
| C# | .NET Core 3.0+ and .NET 5+ (one `netstandard2.1` library) | .NET SDK 8, 10 | none |

A variant has the same API and version as the default package under its own package name; you opt in with
`variants: { py27: {} }` or `variants: { jdk8: {} }` on the target (see the README), and `sdkloom variants <language>`
lists what a kit offers.

## End of life

sdkloom never drops a language version because it reached end of life. Older versions stay supported for as long as the
kit can keep them working, and the author decides which packages to publish. End of life only **warns**:
`sdkloom doctor` lists, for every package, the runtimes found on your machine and what is known about their versions,
with the source of each note. It informs and never fails a build or a test. The kits record these notes today:

- Node.js 18: end of life since 2025-04-30.
- Python 3.8: end of life since 2024-10-07. Python 2.7: end of life since 2020-01-01; the transport needs 2.7.9 or later
  for TLS 1.2, SNI and certificate checks.
- Go 1.18: no longer supported upstream; the SDK needs 1.18 for generics.
- Java 8 and 11: Oracle Premier Support has ended; Extended Support runs until December 2030 and January 2032.

## Versions and support

This is the release policy of sdkloom itself (the `sdkloom` and `@sdkloom/core` npm packages). The SDKs you generate
have their own versions; see the last item.

### Versioning

sdkloom follows [semantic versioning](https://semver.org).

- **Before 1.0 (0.x):** a minor release (0.2.0 to 0.3.0) may contain breaking changes; a patch release (0.2.0 to 0.2.1)
  never does. Every breaking change is listed in [CHANGELOG.md](CHANGELOG.md).
- **From 1.0:** standard semver. Breaking changes only in a major release, new features in a minor release, fixes in a
  patch release.

The `sdkloom` and `@sdkloom/core` packages are released together with the same version.

### What counts as breaking

A change is breaking for sdkloom when an existing project that worked on the previous version needs edits, or produces
different results, without the author having asked for it:

- the **definition API** in `@sdkloom/core` (`sdk`, `t`, `model`, `middleware`, `logic`, `defineConfig`, `get`/`post`…):
  removing or renaming an export, option or type helper, or changing what an existing definition means;
- the **command line**: removing or renaming a command or flag, changing an exit code, or changing the format of a file
  the command writes that other tools read (`sdkloom.lock.json`, `api.json`, `dist/` layouts);
- the **generated SDK's public API for the same definition**: for an unchanged definition and config, a name, signature
  or behaviour in a generated SDK changes in a way `sdkloom diff` would rate as breaking in any language;
- the **scenario format** (`scenarios/*.json`) and the test subset (`spec/subset.md`): a valid scenario, test or
  middleware stops being valid, or starts to give a different result.

These are not breaking: new commands, flags, options, languages and runtime versions; extra output; a bug fix that makes
sdkloom match what its documentation and scenarios already said; changes to anything not listed above (internal
packages such as `@sdkloom/ir`, file layout inside `generated/`, the wording of messages).

### Deprecation

A feature that will be removed is first **deprecated for at least one minor release**. During that time it keeps
working and sdkloom prints a warning that names the replacement. The deprecation is listed in
[CHANGELOG.md](CHANGELOG.md) when it starts and again when the feature is removed.

### Security fixes

| Version | Security fixes |
|---|---|
| Latest minor release (for example 0.3.x) | Yes |
| Previous minor releases | No before 1.0: upgrade to the latest minor |
| After 1.0: latest minor and the previous minor | Yes; the previous minor for 6 months after the latest minor was released |

[SECURITY.md](SECURITY.md) says how to report a vulnerability and how quickly to expect an answer.

### Long-term support and backports

- **Before 1.0** there are no long-term-support branches. Fixes land on `main` and ship in the next release.
- **From 1.0** fixes that qualify (security fixes, and bugs that lose data or break the build of a correct project) are
  backported to the previous minor as patch releases from a `release/x.y` branch (for example `release/1.4`). Backport
  branches are created when a new minor is released and are retired after the 6 months above.

### Generated SDK versions

The packages you publish with sdkloom are not versioned by sdkloom's own version. Their versions are the ones in your
`sdkloom.config.ts`, chosen per release by `sdkloom diff` and `sdkloom version` from the API changes of your
definition. Upgrading sdkloom changes a generated SDK only as far as the policy above allows; `sdkloom build --check`
and `sdkloom diff` show what an upgrade changed in your SDKs.

## Security and releases

- Report vulnerabilities privately: [SECURITY.md](SECURITY.md).
- How releases are made: [Releasing sdkloom](CONTRIBUTING.md#releasing-sdkloom).
- What changed: [CHANGELOG.md](CHANGELOG.md).
