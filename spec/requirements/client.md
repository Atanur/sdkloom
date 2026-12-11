# Client behaviour

### SDKL-JSON-001 (MUST) — status: stable
Decoding keeps object fields and enum values the SDK does not know about (forward compatibility). A server adding a field or an enum value never breaks an existing SDK.

### SDKL-JSON-002 (MUST) — status: stable
A value that does not match the expected shape fails with the JSON path of the mismatch, the expected type and the actual value.

### SDKL-JSON-003 (MUST) — status: stable
`optional` and `nullable` are independent: an absent field is accepted only when it is optional, and null only when it is nullable. One tolerance: null for an optional field that cannot be null reads as absent, because many servers send null for a field they leave out.

### SDKL-JSON-004 (MUST) — status: stable
Encoding leaves out fields that are not set and sends text as UTF-8.

### SDKL-JSON-005 (MUST) — status: draft
A field the definition gives a wire name is sent and read under that name, nested models included, while the SDK exposes it under its own name. A response that carries only the SDK's name does not satisfy a required field.

### SDKL-JSON-006 (MUST) — status: draft
A 64-bit integer (`t.int64()`, from -2^63 to 2^63-1) keeps every digit: it is decoded from a JSON number, and encoded in a body, a path and a query, without passing through a floating-point number. In TypeScript it is a `bigint`, in the other SDKs the language's own 64-bit integer. A value outside the 64-bit range is a decode error.

### SDKL-JSON-007 (MUST) — status: draft
An operation whose result is nullable (`returns: t.nullable(...)`) decodes a JSON `null` response body as null, and a body of the type as that type. A result that is not nullable still fails on `null`.

### SDKL-ERR-001 (MUST) — status: stable
Every non-2xx response becomes an error that carries the status, the decoded body and the request id. Statuses the definition declares use their named error. 429 and 5xx responses are marked retryable.

### SDKL-ERR-002 (MUST) — status: draft
The request id of a response is the first non-empty value of `x-request-id`, `request-id` and `x-amzn-requestid`, found whatever the letter case of the header name. An error for an HTTP response carries it as `requestId` and names it in its message as `Name: HTTP 404 (request id r1)`; without one the message is `Name: HTTP 404`.

### SDKL-ERR-003 (MUST) — status: draft
A Rust `Error` is a `std::error::Error` that reports its cause through `source()`: the `ApiError`, `TransportError` or `DecodeError` it holds, each of which implements `Display` and `std::error::Error`. Errors without an inner error report none.

### SDKL-PIPE-001 (MUST) — status: stable
Middleware runs in this order: SDK-wide `use`, operation `use`, the SDK user's own middleware, then the transport. A middleware may call `next` zero or more times.

### SDKL-PIPE-002 (MUST) — status: stable
An event listener that throws never breaks the call. The failure is reported to the other listeners as `sdkloom.listener_error`.

### SDKL-OBS-001 (MUST) — status: draft
Every call reports its lifecycle to the client's event listeners (see spec/events.md): `request.start` before the first attempt; `request.retry` before every further attempt the middleware makes at the transport; then exactly one of `request.end` (a 2xx response) or `request.error` (any other response, or an error thrown on the way). Events carry `operation`, `method`, `path` (the template), `url` (without query string and fragment), `attempt`, and on the last two `durationMs` measured on the client's clock, `status` and `requestId` when there are any, and for `request.error` an `error` message. A call a middleware makes through `ctx.send` is not an attempt.

### SDKL-OBS-002 (MUST) — status: draft
A client can be given a tracer: an object that starts one span per call and ends it with the status, request id, attempts, duration and error of the call. When the span has a W3C `traceparent` (`00-<32 hex>-<16 hex>-<2 hex>`) it is sent as the `traceparent` header unless the request already has one. Every kit formats and parses `traceparent` the same way and refuses malformed values. A tracer that throws never breaks a call; the failure is reported as `sdkloom.listener_error`. No kit depends on an observability library.

### SDKL-OBS-003 (MUST) — status: draft
Every generated client accepts any number of event listeners: the single `onEvent` option stays, and a list of listeners is accepted next to it. All of them receive every event, in order.

### SDKL-MOCK-001 (MUST) — status: stable
A mock transport fails a request that no route answers, naming the method and the path.

### SDKL-MOCK-002 (MUST) — status: stable
Operation mocks validate the values they return against the response type, answer in order while repeating the last answer, and record every call.

### SDKL-PAGE-001 (MUST) — status: stable
A paginated operation also has an iterator over every item: it fetches pages lazily as the caller iterates, yields each page's items in order, and stops when the definition's rule says the page was the last (no cursor, an empty or short page, or no link with relation type "next" in the Link header, which is read as RFC 8288 describes and followed by calling the same operation at that URL). A cursor is sent back as a query parameter, or, when the definition says so, as a field of the request body, possibly nested (the other fields of the body are sent unchanged and the caller's body is not modified). An error fetching a page ends the iteration with that error.

### SDKL-HOOK-001 (MUST) — status: stable
A webhook is read only after its HMAC signature is verified as the definition describes it. The algorithm is SHA-256 unless the definition says SHA-1 or SHA-512. The signed text is built from the raw body, the named headers and, for a composite header, its named parameters. The signature header either holds several signatures separated by a separator, each starting with a prefix, or is a composite header of `key=value` parameters (Stripe's `t=…,v1=…,v1=…`) whose timestamp parameter and signature parameters are read by name: parameters with other names (an older `v0`) are ignored, and any one of several signatures may match. The verifier takes one secret or a list of secrets (rotation): the webhook is accepted when one signature matches one secret, a secret that cannot be used (invalid base64) does not stop the others from being tried, and an empty list is refused. Signatures are compared in constant time, without stopping at the first match, and with a timestamp (a header or a composite parameter) a webhook signed further from now than the tolerance is refused. Every refusal is a WebhookSignatureError.

### SDKL-SSE-001 (MUST) — status: stable
An operation that streams server-sent events returns an iterator over them that yields each event as soon as its blank line arrives, without waiting for the response to end. Lines end in CRLF, LF or CR, also when split across reads; a leading byte order mark and comment lines are ignored; data lines join with LF; the event type is "message" unless the server named one; the last event ID carries over to later events; an event without data is not dispatched and an unfinished event at the end is dropped. Typed data is read as JSON (a DecodeError otherwise), string data stays text. Error responses are read whole and raise their declared errors.

### SDKL-HELP-001 (MUST) — status: stable
Middleware helpers behave the same in every language: randomUUID() returns a version 4 UUID in lower case from the platform's cryptographic random source where it has one; hmacSha256Hex and hmacSha256Base64 return HMAC-SHA256 of the UTF-8 text with the UTF-8 key, in lower-case hex or standard Base64; a request's text() is its body decoded as UTF-8, "" without a body.

### SDKL-WAIT-001 (MUST) — status: stable
A long-running operation also has a method that starts the work and then calls the poll operation with the id from the result (a string or an int) and the arguments of the first call that the poll operation also takes (path, query and header parameters of the same name and type), sleeping on the client's clock between polls, until the status field holds one of the done values; it returns that result. A result that is already done is returned without polling. When the next poll would come after the timeout it fails with a WaitTimeoutError; errors from the calls end the wait.

### SDKL-VERSION-001 (MUST) — status: stable
An SDK whose API has versions lets a client pin one (the newest by default) and sends it in the API's version header on every request. Calling an operation that only exists from a newer version than the pinned one, or pinning a version the SDK does not know, fails with an ArgumentError before any request is sent.

### SDKL-ASYNC-001 (MAY) — status: stable
A Python or Rust target may opt in to an async client (`async: true` in its config) next to the synchronous one. It needs no third-party package and no particular runtime: it runs the blocking call, with the same middleware, on a worker thread and completes without blocking the caller's event loop or executor. A call returns the same result or error as the synchronous call; paginated and event-stream operations are iterated asynchronously and still fetch and read only as the consumer asks; waiting uses the client's clock. Nothing starts before the call is awaited or iterated, and dropping or cancelling it does not stop work already started.

### SDKL-RETRY-001 (MUST) — status: draft
The client retries a retryable outcome (a 408, 429 or 5xx response, or a `network` or `timeout` transport error) up to the policy's `maxRetries` (default 0: off), waiting `min(maxDelayMs, initialDelayMs * 2^(n-1))` with optional jitter, through the client's clock. See [resilience.md](../resilience.md#retries-sdkl-retry-001-sdkl-retry-002-sdkl-retry-003).

### SDKL-RETRY-002 (MUST) — status: draft
A retryable response's `Retry-After`, as delta-seconds or an HTTP-date, replaces the backoff delay, capped at `maxDelayMs`.

### SDKL-RETRY-003 (MUST) — status: draft
A POST or PATCH is retried only when it carries the idempotency header (from the call's idempotency key or `autoIdempotencyKey`, the same key on every attempt) or the policy sets `retryNonIdempotent`.

### SDKL-ERR-004 (MUST) — status: draft
`ApiError.retryable` is true for 408, 429 and every 5xx; `TransportError.retryable` is true for the `network` and `timeout` reasons and false for a cancellation.

### SDKL-CALL-001 (MUST) — status: draft
Every operation method accepts call options: a timeout, extra headers, a retry policy that replaces the client's, an idempotency key and the language's cancellation. Middleware sees the call's timeout in its context.

### SDKL-LIFE-001 (MUST) — status: draft
A client can be closed (close, Close, Dispose, Drop, a context manager) and closing releases the connections its default transport pools; default transports reuse connections.

### SDKL-LIFE-002 (MUST) — status: draft
A cancelled call fails with a cancellation of its own (never a `network` transport error), stops a retry's wait, and is never retried.
