# HTTP

### SDKL-HTTP-001 (MUST) — status: stable
Header names are matched case-insensitively. Setting a header replaces any value with the same name instead of adding a second one.

### SDKL-HTTP-002 (MUST) — status: stable
Path parameters are percent-encoded. Query parameters are appended in definition order; a list value repeats the name once per item; an absent value is left out.

### SDKL-HTTP-003 (MUST) — status: stable
A response body can be read as bytes, text or JSON any number of times. An empty body has no JSON value.

### SDKL-HTTP-004 (MUST) — status: stable
The default transport reports a timeout, a cancellation and a network failure as transport errors with distinct reasons.
