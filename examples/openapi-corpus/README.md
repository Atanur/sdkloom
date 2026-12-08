# OpenAPI corpus

Offline fixtures shaped like public APIs, used to check that real-world OpenAPI documents import and build:

| Document | Shaped like | What it exercises |
|---|---|---|
| `bookshop.json` | a small shop | the clean case, and a nullable response body |
| `petstore3.json` | Swagger Petstore (OpenAPI 3.0) | relative server, several body types, OAuth implicit, `default` responses |
| `github-like.json` | api.github.com | nullable components and responses, `oneOf` and `anyOf` in bodies, 3xx statuses |
| `stripe-like.json` | Stripe spec3 | `anyOf` and `deepObject` query parameters, empty enum members, form bodies, recursive models |
| `digitalocean-like.json` | DigitalOcean | shared 4XX/5XX/default responses, readOnly ids, writeOnly fields, `oneOf` request bodies |
| `asana-like.json` | Asana | comma-separated `opt_fields` (form, no explode), `data` envelopes, readOnly gids |
| `webhooks-31.json` | OpenAPI 3.1 | top-level `webhooks`, type arrays with `"null"` |
| `unsupported-swagger2.json`, `unsupported-yaml.yaml` | | what is not supported (Swagger 2.0, YAML), each as its own reproduction |

They are small, hand-written documents, not copies of the real specifications (those are megabytes). Nothing here is fetched: the check runs without a network.

```sh
node scripts/openapi-corpus.ts            # the report: buildable, lossy or unsupported per document
node scripts/openapi-corpus.ts --check    # also compares with expected.json and fails on a change or a crash
node scripts/openapi-corpus.ts --json
```

- **buildable**: imports, builds in all six languages, and everything was carried over.
- **lossy**: builds, but constructs were left out or approximated; each is a diagnostic with a code (`sdkloom import openapi --diagnostics`).
- **unsupported**: cannot be imported or built; the report names the error and the command that reproduces it.

`expected.json` is the status each document must keep. A document that changes status, or one the importer or a generator crashes on, fails `npm run verify`. To add a document, put it in `specs/`, run the report, read it, and add its status to `expected.json`.
