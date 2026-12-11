# HTTP

### SDKL-HTTP-001 (MUST) — status: stable
Header names are matched case-insensitively. Setting a header replaces any value with the same name instead of adding a second one.

### SDKL-HTTP-002 (MUST) — status: stable
Path parameters are percent-encoded; a `{+name}` placeholder (RFC 6570 reserved expansion, limited to "/") keeps the value's slashes and encodes each segment on its own; a path parameter (or, for `{+name}`, a segment) of "." or ".." is refused with an ArgumentError before any request, because URL parsers read it as a step up the path even when percent-encoded. Query parameters are appended in definition order; a list value repeats the name once per item; an absent value is left out.

### SDKL-HTTP-006 (MUST) — status: draft
A path, query or header parameter the definition gives a wire name is read from the caller under its own name and sent under the wire name: the path template's placeholder, the query key, the header name. The wire name is never exposed as a method argument.

### SDKL-HTTP-003 (MUST) — status: stable
A response body can be read as bytes, text or JSON any number of times. An empty body has no JSON value.

### SDKL-HTTP-004 (MUST) — status: stable
The default transport reports a timeout, a cancellation and a network failure as transport errors with distinct reasons.

### SDKL-HTTP-005 (MUST) — status: stable
A multipart body is sent as multipart/form-data (RFC 7578) with a random boundary: one part per field or file, in the order they were added, each with a Content-Disposition of form-data naming it (and giving the file name for a file, with the file's Content-Type), quotes and line breaks in names percent-encoded, and the closing boundary at the end.

### SDKL-HTTP-007 (MUST) — status: draft
A `form` body is sent as `application/x-www-form-urlencoded`: the model's fields under their wire names, sorted by name, each as `name=value` percent-encoded like a query string (a space is `+`); a list repeats its name once per item, an absent or null field is left out, a bool is `true` or `false`.

### SDKL-HTTP-008 (MUST) — status: draft
An operation's `contentType` replaces the default Content-Type of its JSON, bytes or stream body (`application/merge-patch+json`, `application/vnd.api+json`, `image/png`) and its `accept` replaces the default Accept header of its result. Neither changes how the body is encoded or the result decoded, except that a result whose `accept` is not a JSON media type is read as text.

### SDKL-HTTP-009 (MUST) — status: draft
A result whose `accept` is not a JSON media type and whose `returns` is a string is the response body as UTF-8 text (`text/plain`, `text/csv`, `application/xml`), never parsed as JSON.

### SDKL-HTTP-010 (MUST) — status: draft
A `204 No Content` response, or one with an empty body, never reaches a JSON parser. When the operation's `returns` is optional the call gives no result; a required JSON result with no body is a decode error naming the missing body; a text result is the empty string.

### SDKL-HTTP-011 (MUST) — status: draft
`HEAD` and `OPTIONS` are operation methods like the others. A `HEAD` operation has no body and no result; its answer is read from the response headers.

### SDKL-HTTP-012 (MUST) — status: draft
The response headers an operation declares are handed over, typed, with the raw result: matched case-insensitively, converted to the declared type, absent when the response does not carry an optional one. A required header the response lacks, or one that does not convert, is a decode error.

### SDKL-HTTP-013 (MUST) — status: draft
A multipart body whose operation names its parts is checked before any request is sent: a required part must be present, a text field must not have a file name and a file must have one, and a part the operation does not name is refused, each with an ArgumentError. A file sent without a content type takes the part's declared one. Without named parts any fields and files are accepted.

### SDKL-HTTP-014 (MUST) — status: draft
Default transports never follow redirects; the client follows 301, 302, 303, 307 and 308 itself, up to `maxRedirects` (default 5) per attempt, resolving `Location` against the request URL, never from `https` to `http`, turning 303 (and 301 or 302 for a method other than GET or HEAD) into a GET without a body, and removing `Authorization`, `Cookie` and `Proxy-Authorization` once the origin changes. See [resilience.md](../resilience.md#redirects-sdkl-http-014).

### SDKL-HTTP-015 (MUST) — status: draft
A chunked response body is read whole; a body that ends before its `Content-Length` is a transport error (`network`); a response that does not arrive within the call's timeout is a transport error (`timeout`).

### SDKL-HTTP-016 (MUST) — status: draft
A `stream` request body is sent as it is read, with chunked transfer encoding and no Content-Length, and a `stream` result is handed over as the response body arrives (TypeScript `AsyncIterable<Uint8Array>`, Python an iterator of `bytes`, Java `InputStream`, Go `io.Reader`, Rust `Read`, C# `Stream`); neither is collected in memory, so a payload of any size moves in bounded chunks. An error response's body is still read whole. A stream that can be read only once (a generator, an `InputStream`) and is sent again, by a retry say, fails with an error instead of sending an empty body. A `bytes` body or result is a value held in memory; large payloads use `stream`.
