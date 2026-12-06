# Security Policy

## Reporting a vulnerability

Please do **not** open a public issue for security problems.

Report vulnerabilities privately through GitHub: open the repository's **Security** tab and choose **Report a vulnerability**. Include the affected version, steps to reproduce and the impact you expect.

We aim to acknowledge reports within 3 working days and to agree on a fix and disclosure timeline with you.

## Scope

- The sdkloom toolchain (this repository).
- Code that sdkloom generates into SDKs, including kit blocks.

## Supported versions

Security fixes follow the version policy in [SUPPORT.md](SUPPORT.md#versions-and-support):

| Version | Security fixes |
|---|---|
| Latest minor release (0.x) | Yes |
| Older 0.x releases | No: upgrade to the latest minor |
| After 1.0: latest minor, and the previous minor for 6 months | Yes |

Before 1.0 there are no long-term-support branches; after 1.0, fixes for the previous minor ship as patch releases from a `release/x.y` branch.
