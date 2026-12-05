# sdkloom specification

## Requirements (`spec/requirements/*.md`)

Every behaviour that kits and generators must share is a numbered requirement:

```md
### SDKL-HTTP-003 (MUST) — status: draft
Query parameters are appended in the order they are defined and percent-encoded per RFC 3986.
```

- **Level:** `MUST`, `SHOULD` or `MAY` (RFC 2119).
- **Status:** `draft` or `stable`. A requirement becomes `stable` only after conformance cases pass in at least two languages.
- Kit blocks and tests reference requirements with an `@requirement SDKL-HTTP-003` tag; conformance cases list them in `requirements`.

`sdkloom spec check` fails when a tag points to an unknown requirement (REQ001) or a requirement has no test (REQ002).

## Other specifications

- [`subset.md`](subset.md) — the restricted TypeScript subset that middleware and tests are written in.
- [`events.md`](events.md) — names and fields of events emitted with `ctx.emit`.
