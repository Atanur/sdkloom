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
