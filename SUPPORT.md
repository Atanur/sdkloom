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

## Security and releases

- Report vulnerabilities privately: [SECURITY.md](SECURITY.md).
- How releases are made: [Releasing sdkloom](CONTRIBUTING.md#releasing-sdkloom).
- What changed: [CHANGELOG.md](CHANGELOG.md).
