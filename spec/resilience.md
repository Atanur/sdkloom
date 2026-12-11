# Resilience, redirects and lifecycle

What every generated SDK does, in all six languages, about redirects, retries, idempotency, per-call options,
cancellation and closing a client. The numbered requirements are in [requirements/http.md](requirements/http.md) and
[requirements/client.md](requirements/client.md); this page is the shared algorithm the kits implement, so that the
languages cannot drift.

## Redirects (SDKL-HTTP-014)

Transports never follow redirects: every default transport returns a 3xx response as it is (`fetch` with
`redirect: "manual"`, a `urllib` handler that does not redirect, Go's `CheckRedirect` returning `http.ErrUseLastResponse`,
`HttpClient.Redirect.NEVER` / `setInstanceFollowRedirects(false)`, `AllowAutoRedirect = false`, and Rust's `StdTransport`,
which never did). The client follows them itself, in one place per kit (`client.redirect`), so that the policy is the
same everywhere and applies to the headers middleware added:

1. A response is followed when its status is 301, 302, 303, 307 or 308, it has a `Location` header, and fewer than
   `maxRedirects` redirects were followed in this attempt (default **5**; `0` turns following off).
2. `Location` is resolved against the URL of the request that got the redirect (RFC 3986, section 5).
3. An `https` request is never redirected to `http`: the 3xx is returned as it is.
4. 303, and 301 or 302 answering anything but `GET` or `HEAD`, become a `GET` without a body (a `HEAD` stays a
   `HEAD`); `Content-Type` and `Content-Length` are removed. 307 and 308 keep the method and the body.
5. When the new URL's origin (scheme, host and port, compared case-insensitively, a missing port being the scheme's
   default) differs from the previous one, `Authorization`, `Cookie` and `Proxy-Authorization` are removed (matched
   case-insensitively) and never put back for later hops.
6. When the limit is reached, the last 3xx is the response (and so an `ApiError`).

Redirects happen inside one attempt: the observer sees one attempt, and a retry starts again from the original request.

## Retries (SDKL-RETRY-001, SDKL-RETRY-002, SDKL-RETRY-003)

Built-in retries are **off by default** (`maxRetries: 0`): an SDK whose definition already has a retry middleware must
not retry twice. They are turned on per client (the `retry` option) or per call (`CallOptions.retry`, which replaces the
client's policy for that call). The policy has these fields, under these names in every language (in its casing):

| Field | Default | Meaning |
|---|---|---|
| `maxRetries` | 0 | Retries after the first attempt. |
| `initialDelayMs` | 500 | The delay before the first retry. |
| `maxDelayMs` | 30000 | The longest delay, also the cap for `Retry-After`. |
| `jitter` | true | Each backoff delay is multiplied by a random factor in [0.5, 1.0). |
| `retryNonIdempotent` | false | Retry `POST` and `PATCH` even without an idempotency key. |
| `idempotencyHeader` | `Idempotency-Key` | The header an idempotency key is sent in. |
| `autoIdempotencyKey` | false | Give a `POST` or `PATCH` that has no key a random UUID v4 key, the same for every attempt. |

The algorithm runs after the middleware chain and around the transport (middleware runs once; each attempt after the
first is one `request.retry` event):

1. Attempt `n` (from 1) sends the request. A per-call idempotency key is sent in `idempotencyHeader` on every attempt;
   otherwise, with `autoIdempotencyKey` and a `POST` or `PATCH` without that header, one UUID is made before the first
   attempt and sent on every attempt.
2. The outcome is retryable when it is a response whose status is 408, 429 or 500–599 (`ApiError.retryable`), or a
   transport error whose `retryable` is true (reasons `network` and `timeout`; never a cancellation).
3. The request may be repeated when its method is `GET`, `HEAD`, `OPTIONS`, `PUT`, `DELETE` or `TRACE`, when it carries
   the `idempotencyHeader`, or when `retryNonIdempotent` is set.
4. If the outcome is retryable, the request may be repeated and `n <= maxRetries`, the client waits and sends attempt
   `n + 1`; otherwise the outcome is final (a response goes on to become a result or an `ApiError`).
5. The wait: when the response has `Retry-After` as delta-seconds (`120`) or an HTTP-date
   (`Wed, 21 Oct 2015 07:28:00 GMT`, compared with the client's clock), that many milliseconds, at least 0 and at most
   `maxDelayMs`, without jitter; otherwise `min(maxDelayMs, initialDelayMs * 2^(n-1))`, times the jitter factor when
   `jitter` is on. An unreadable `Retry-After` is ignored.
6. The wait uses the client's `Clock.sleep`; a cancelled call stops waiting and fails as a cancellation.
7. A call timeout bounds each attempt, not the sum of them.

`ApiError.retryable` is true for 408, 429 and every 5xx. `TransportError.retryable` is true for `network` and `timeout`.

## Per-call options (SDKL-CALL-001)

Every operation method takes the call options, in the form each language already uses:

| Option | TypeScript | Python | Go | Java | C# | Rust |
|---|---|---|---|---|---|---|
| timeout | `timeoutMs` | `timeout_ms` | `TimeoutMs` | `timeoutMs` | `TimeoutMs` | `timeout_ms` |
| extra headers | `headers` | `headers` | `Headers` | `headers` | `Headers` | `headers` |
| retry policy | `retry` | `retry` | `Retry` | `retry` | `Retry` | `retry` |
| idempotency key | `idempotencyKey` | `idempotency_key` | `IdempotencyKey` | `idempotencyKey` | `IdempotencyKey` | `idempotency_key` |
| cancellation | `signal` (AbortSignal) | asyncio task cancellation | `context.Context` | `Cancellation` | `CancellationToken` | dropping the async future |

Middleware sees the call's timeout as `ctx.timeoutMs` (absent when there is none) and, in TypeScript, the call's
`ctx.signal`, so that a deadline-aware middleware can budget its own retries.

## Lifecycle (SDKL-LIFE-001, SDKL-LIFE-002)

- A client can be closed: `close()` (TypeScript, Python, Java `AutoCloseable`), `Close()` (Go), `Dispose()` (C#
  `IDisposable`), `Drop` (Rust). Closing releases pooled connections the default transport owns; a transport the user
  passed in is the user's to close. Python clients are context managers (`with` / `async with`).
- Default transports reuse connections: Python's `UrllibTransport` keeps one `http.client` connection per origin and
  thread, Rust's `StdTransport` keeps idle keep-alive connections per origin, C# uses `SocketsHttpHandler` with a
  `PooledConnectionLifetime` so DNS changes are seen.
- Cancellation is a transport error with a reason of its own (`cancelled`; `aborted` in TypeScript, where it already
  had that name; C# keeps `OperationCanceledException`), never `network`, and it is never retried.
- The Rust `AsyncClient` runs blocking calls on a bounded pool of worker threads (default 8 per pool) instead of one
  thread per call.

## What the conformance suite runs

The shared cases (`conformance/cases`) cover redirect following, the 303 method change, the redirect limit, retries on
503, 408 and 429 with `Retry-After`, no retry of a `POST` without a key, retries being off by default, a chunked
response, a truncated body and a timeout. Besides the middleware settings, a case's `config` may hold `retry` (the
policy, camelCase field names), `maxRedirects` and `timeoutMs` (default 5000), which every harness passes to the client.
An answer may hold `delayMs` (wait before answering), `chunked` (send the body with chunked transfer coding) and
`truncate` (announce a `Content-Length` 16 bytes longer than the body, send the body and close the connection).

TLS, proxies and compression are not in the shared cases yet: Rust's standard library has neither TLS nor inflate, so
such a case would be not-applicable there, and the other languages' TLS stacks are the platform's. They stay open in
issue #11.
