# From an SDK feature to sdkloom

Each row: what you find in the existing SDK, and what to write in the definition. Everything comes from
`@sdkloom/core`. The full examples are [examples/payments](../../../examples/payments/sdk/index.ts) and
[examples/openapi-shop](../../../examples/openapi-shop/sdk/index.ts).

## Client and environments

| Existing SDK | sdkloom |
|---|---|
| Client class with a base URL | `sdk("Payments", { servers: { production: "https://…", sandbox: "https://…" }, operations: {…} })` |
| A client option (API key, region, max retries) | a middleware's `config: { apiKey: t.secret(), maxRetries: t.optional(t.int()) }`, read as `ctx.config.apiKey` |
| Secret options that must not appear in logs | `t.secret()`: masked in events and recorded scenarios |
| Dated API versions in a header | `apiVersions: { header: "x-version", values: ["2025-06-01", "2026-12-01"] }`; `since: "2026-12-01"` on newer operations |

## Operations

| Existing SDK | sdkloom |
|---|---|
| `GET /items/{id}` method | `getItem: get("/items/{id}", { path: { id: t.string() }, returns: Item })` |
| POST/PUT/PATCH/DELETE | `post`, `put`, `patch`, `del` with `body: Model` |
| Query parameters | `query: { limit: t.optional(t.int()) }` |
| Header parameters | `headers: { "idempotency-key": t.optional(t.string()) }` |
| A path value with slashes (`a/b/c.pdf`) | `"/files/{+key}"` |
| Typed errors per status | `errors: { 404: "NotFound", 422: { name: "Invalid", type: Problem } }` |
| Deprecated / beta methods | `deprecated: "Use refundPayment."`, `stability: "beta"` |
| Per-operation middleware | `use: [myMiddleware]` on the operation |
| Download returning bytes (small, held in memory) | `returns: t.bytes()` |
| Streaming download (large, read as it arrives) | `returns: t.stream()` |
| Streaming upload (sent chunked as it is read) | `body: t.stream()` |
| Multipart upload | `body: t.multipart()`, or `t.multipart({ file: part.file(), note: part.field({ optional: true }) })` to have the SDK check the parts; callers build a `MultipartForm` |
| Form-urlencoded body (OAuth2 token endpoints) | `form: TokenRequest` |
| Custom request or response media type | `contentType: "application/merge-patch+json"`, `accept: "text/csv"` (a non-JSON `accept` with `returns: t.string()` reads text) |
| 204 No Content, empty bodies | `returns: t.optional(Model)`; an operation without `returns` already accepts them |
| HEAD, OPTIONS | `head(path, spec)`, `options(path, spec)` |
| Response headers (`ETag`, `X-RateLimit-*`, `Location`) | `responseHeaders: { etag: t.string() }` |
| Server-sent events | `events: EventModel` (or `t.string()` to keep raw text) |
| Cursor pagination | `paginate: page.cursor({ items: "items", next: "nextCursor", param: "cursor" })` |
| Cursor in a JSON body (GraphQL `variables.after`) | `paginate: page.cursor({ items: "items", next: "nextCursor", body: "variables.after" })` |
| `has_more` pagination (last item's id is the cursor) | `paginate: page.after({ items: "data", more: "has_more", param: "after", id: "id" })` |
| Offset pagination | `paginate: page.offset({ items: "events", param: "offset", limit: "limit" })` |
| Link header pagination | `paginate: page.link({ items })`, or `page.link()` when the operation returns the list |
| Start job, then poll until done | `wait: poll({ poll: "getExport", param: "id", from: "id", field: "status", done: ["succeeded", "failed"] })` |

## Models

| Existing SDK | sdkloom |
|---|---|
| Class / interface / dataclass / record / struct | `model("Payment", { … }, { doc })` |
| string, int, float, bool | `t.string()`, `t.int()`, `t.number()`, `t.bool()` |
| Money as a decimal string | `t.decimal()` (never `t.number()` for money) |
| Timestamps | `t.datetime()` (RFC 3339 text, checked when read) |
| Dates, UUIDs | `t.date()` (RFC 3339 `2026-01-01`), `t.uuid()`; strings in every SDK, checked when read |
| Binary data inside JSON (base64) | `t.bytes()` in a model field, list or map: the language's bytes type, base64 on the wire |
| Arbitrary JSON (`any`, `object`, `JsonNode`) | `t.unknown()`: any JSON value, kept and sent back as received |
| Model that contains itself (tree, linked list), or two that refer to each other | `t.lazy(() => Node)`, e.g. `const Node: ModelType<NodeShape> = model("Node", { children: t.list(t.lazy(() => Node)) })`; a cycle needs an optional, nullable, list or map field (or a union with another way out) |
| Enum | `t.enum(["pending", "succeeded"])`; unknown values from the server are kept, not errors |
| Field named `replyTo` in code, `reply_to` on the wire | `replyTo: t.optional(t.string({ wire: "reply_to" }))`; for a model, union or list: `t.wire("reply_to", t.optional(Model))` |
| Field that may be missing | `t.optional(…)` |
| Field that may be `null` | `t.nullable(…)`; both: `t.optional(t.nullable(…))` |
| List / dictionary | `t.list(…)`, `t.map(…)` (string keys) |
| Field that is a string or a list of strings (any variants of different JSON kinds) | `t.oneOf(t.string(), t.list(t.string()))`; optional name: `t.oneOf(a, b, { name: "To" })`; a model field, or an operation body or result; a value no variant matches is kept as an unknown variant |
| Union without a discriminator field (two objects told apart by their fields) | `t.oneOf(User, Team)`: an object is the first model whose required fields it has; put the model with more required fields first |
| Polymorphic type with a `type` field | `union("PaymentMethod", "type", { card: Card, bank_transfer: BankTransfer })` |
| Inheritance (`Base` + subclasses) | copy the base fields into each model, or a union if there is a discriminator |
| Unknown fields from newer servers | nothing to do: every SDK ignores them; `sdkloom contract` lists them |
| A model used both in requests and responses, with fields the server fills | one model; fields the client never sends are `t.optional(…)` |
| Operation that returns no content (204) | leave out `returns` |

## Behaviour

| Existing SDK | sdkloom |
|---|---|
| Bearer / API key / basic auth | `sdkloom recipe add bearer` (`apiKeyHeader`, `basic`) |
| OAuth 2.0 client credentials | `sdkloom recipe add oauthClientCredentials` |
| OAuth 2.0 refresh token grant (with rotation) | `sdkloom recipe add oauthRefreshToken` |
| Dynamic credentials, token provider callback (Vault, AWS STS, workload identity) | a `t.credential()` config field: text or a function, called before every request |
| Public endpoint (OpenAPI `security: []`) | `auth: []` on the operation; authentication middleware are declared with `auth: true` |
| Alternative auth schemes (OR) | `auth: [[apiKeyHeader], [oauthClientCredentials]]` on the operation |
| Leave one SDK-wide middleware out of an operation | `skip: [retry]` on the operation |
| mTLS / private CA | TypeScript `tls: { ca, cert, key }`, Python `ssl_context`, Java `sslContext`, Go `TLSConfig`, C# `ClientCertificates`/`TrustedRoots`; Rust: a TLS transport |
| HMAC request signing | `sdkloom recipe add hmacSign` |
| Retries with backoff | `sdkloom recipe add retry` |
| Automatic idempotency keys | `sdkloom recipe add idempotencyKey` |
| User-Agent | `sdkloom recipe add userAgent` |
| Interceptor / hook that edits requests | `middleware("name", { config }, async (req, next, ctx) => …)` in the subset |
| Logging / metrics hooks | `ctx.emit("event.name", { … })`; callers subscribe in every language |
| Caching a token between calls | `ctx.state.get/set(key, value, { ttlMs })` |
| Parsing or normalising text in a middleware (split a token or path, trim and lower-case header names, sort a query string) | `split`, `join`, `slice`, `indexOf`, `startsWith`, `trim`, `toLowerCase`, `replace`, `toSorted` in the subset (SL-T014 to SL-T016); the feature map in `spec/subset.md` lists what each unlocks and what stays outside (`Date`, SHA-256, `atob`, regular expressions, decimals) |
| Helper functions with business rules | `logic("feeCents", { input: {…}, returns: t.int() }, (input) => …)` in `logic: [...]` |
| Async client in Python or Rust (aiohttp, httpx, tokio) | `async: true` on the target: `Async<Name>Client` (asyncio) or `AsyncClient` (futures); the standard library has no async HTTP, so each call runs the blocking client on a thread; not in the py27 variant |
| Webhook signature check | `webhooks: { name: webhook({ payload, signature: hmacSignature({ … }) }) }` |
| Code that only one language can express | `custom/<language>/…` native middleware (log it as a gap) |

## Not available yet (log these, then see gaps.md)

- Cookie parameters.
- Unions without a discriminator whose variants share a JSON kind other than object (two strings told apart by their
  format): `t.oneOf` tells string, number, bool and list apart, and objects by their required fields.
- XML request bodies (they go through `t.bytes()` with a `contentType`).
- Extra methods on generated models.
- Non-blocking I/O in the Python and Rust async clients (they run the blocking client on threads; a library that needs one connection per task rather than one thread per call needs its own transport).
- WebSockets.
