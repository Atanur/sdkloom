# Event conventions

Kits and recipes report what happens with `ctx.emit(name, fields)`. This document lists every event name, its fields and their mapping to OpenTelemetry semantic conventions. The mapping is documentation only: sdkloom never depends on an observability library.

Field names are the same in every language (camelCase). Absent values (no status, no request id) are left out.

## Built-in request lifecycle events (SDKL-OBS-001)

Emitted by the kit for every call, before any user middleware event. Exactly one of `request.end` and `request.error` closes a call.

| Event | When | Fields |
|---|---|---|
| `request.start` | before the first attempt | `operation`, `method`, `path`, `url`, `attempt` (1) |
| `request.retry` | before each further attempt at the transport (a middleware called `next` again) | `operation`, `method`, `path`, `url`, `attempt` (2, 3, …), and `status` or `error` of the attempt before |
| `request.end` | a 2xx response arrived | `operation`, `method`, `path`, `url`, `attempt`, `status`, `durationMs`, `requestId` |
| `request.error` | a non-2xx response, a transport failure or an error a middleware threw | `operation`, `method`, `path`, `url`, `attempt`, `durationMs`, `error`, and `status`, `requestId` when there was a response |

- `path` is the operation's path template (`/payments/{id}`), `url` the URL without query string and fragment (both can carry credentials).
- `durationMs` is measured on the client's clock from the start of the call.
- `request.retry` is counted at the transport: a call a middleware makes with `ctx.send` is not an attempt.

| Field | OpenTelemetry attribute |
|---|---|
| `method` | `http.request.method` |
| `url` | `url.full` |
| `status` | `http.response.status_code` |
| `attempt` (above 1) | `http.request.resend_count` (`attempt - 1`) |
| `requestId` | `sdkloom.request_id` |
| `operation` | `sdkloom.operation` |
| `error` | `error.type` / span status message |

## Listener failures

`sdkloom.listener_error` with `event` and `error`: a listener (or tracer) that threw. It is delivered to the other listeners only.

## Tracing (SDKL-OBS-002)

A tracer given to the client is asked for one span per call named `<method> <path>` with the attributes `http.request.method`, `url.full`, `sdkloom.operation` and `sdkloom.path`. The span ends with `status`, `requestId`, `attempts`, `durationMs` and `error`. A span's `traceparent` is sent as the `traceparent` header (W3C Trace Context), unless the request has one already.
 
## Logging

Every kit has a `logListener` helper that hands each event to a structured logger as `(level, name, fields)`: `error` for `request.error`, `warn` for `request.retry`, `info` otherwise.
