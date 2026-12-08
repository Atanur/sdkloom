// @requirement SDKL-OBS-001
// @requirement SDKL-OBS-002
// @requirement SDKL-OBS-003
// @requirement SDKL-ERR-002
import { test } from "node:test";
import assert from "node:assert/strict";
import { callOperation, entry, type ClientRuntime, type OperationSpec } from "../src/client.ts";
import { createState, type Clock, type EventFields } from "../src/context.ts";
import { ApiError, requestIdOf } from "../src/errors.ts";
import { HttpResponse } from "../src/http.ts";
import { formatTraceparent, logListener, newSpanId, newTraceId, newTraceparent, parseTraceparent, safeUrl, type Span, type SpanResult, type Tracer } from "../src/observe.ts";
import type { Transport } from "../src/transport.ts";

let now = 0;
const CLOCK: Clock = { now: () => now, sleep: async () => undefined };
const GET: OperationSpec<unknown> = { name: "getOrder", method: "GET", path: "/orders/{id}", params: [{ name: "id", in: "path" }, { name: "key", in: "query" }], result: "json", errors: {}, use: [] };

type Seen = readonly [string, EventFields];

function runtime(transport: Transport, seen: Seen[], overrides: Partial<ClientRuntime> = {}): ClientRuntime {
  return {
    baseUrl: "https://api.test/v1",
    transport,
    middleware: [],
    registry: {},
    userMiddleware: [],
    clock: CLOCK,
    state: createState(CLOCK),
    listeners: [(name, fields) => seen.push([name, fields])],
    ...overrides,
  };
}

const json = (status: number, value: unknown, headers: readonly (readonly [string, string])[] = []): HttpResponse => new HttpResponse(status, headers, new TextEncoder().encode(JSON.stringify(value)));

test("a successful call reports start and end with the request id and the duration", async () => {
  const seen: Seen[] = [];
  now = 100;
  const transport: Transport = async () => {
    now = 142;
    return json(200, {}, [["X-Amzn-RequestId", "amz-1"]]);
  };
  await callOperation(runtime(transport, seen), GET, { id: "o1", key: "secret" });

  const base = { operation: "getOrder", method: "GET", path: "/orders/{id}", url: "https://api.test/v1/orders/o1" };
  assert.deepEqual(seen, [
    ["request.start", { ...base, attempt: 1 }],
    ["request.end", { ...base, attempt: 1, status: 200, requestId: "amz-1", durationMs: 42 }],
  ]);
});

test("a non-2xx response reports request.error with the status, request id and message", async () => {
  const seen: Seen[] = [];
  const transport: Transport = async () => json(503, {}, [["request-id", "r-9"]]);
  await assert.rejects(callOperation(runtime(transport, seen), GET, { id: "o1" }), (error: unknown) => error instanceof ApiError && error.message === "ApiError: HTTP 503 (request id r-9)");

  const [, fields] = seen[1] ?? ["", {}];
  assert.equal(seen[1]?.[0], "request.error");
  assert.deepEqual({ status: fields["status"], requestId: fields["requestId"], error: fields["error"] }, { status: 503, requestId: "r-9", error: "ApiError: HTTP 503 (request id r-9)" });
  assert.equal(seen.filter(([name]) => name === "request.end").length, 0);
});

test("a transport failure reports request.error without a status", async () => {
  const seen: Seen[] = [];
  const transport: Transport = async () => {
    throw new Error("socket closed");
  };
  await assert.rejects(callOperation(runtime(transport, seen), GET, { id: "o1" }), /socket closed/);
  assert.deepEqual(seen.map(([name]) => name), ["request.start", "request.error"]);
  assert.equal(seen[1]?.[1]["error"], "socket closed");
  assert.equal("status" in (seen[1]?.[1] ?? {}), false);
});

test("every further attempt reports request.retry, a ctx.send call is no attempt", async () => {
  const seen: Seen[] = [];
  let calls = 0;
  const transport: Transport = async (request) => {
    if (request.header("x-token") !== undefined) return json(200, {});
    calls += 1;
    if (calls === 1) throw new Error("reset");
    return json(calls === 2 ? 500 : 200, {});
  };
  const retry = entry("retry", async (request, next, ctx) => {
    await ctx.send(request.withHeader("x-token", "1"));
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const response = await next(request);
        if (response.status < 500) return response;
      } catch {
        // try again
      }
    }
    throw new Error("gave up");
  }, {});
  await callOperation(runtime(transport, seen, { middleware: [retry] }), GET, { id: "o1" });

  const retries = seen.filter(([name]) => name === "request.retry").map(([, fields]) => fields);
  assert.equal(retries.length, 2);
  assert.deepEqual(retries.map((fields) => fields["attempt"]), [2, 3]);
  assert.equal(retries[0]?.["error"], "reset");
  assert.equal(retries[1]?.["status"], 500);
  assert.equal(seen.at(-1)?.[1]["attempt"], 3);
});

test("a throwing listener never breaks the call and the other listeners still hear it", async () => {
  const seen: Seen[] = [];
  const listeners = [
    (): void => {
      throw new Error("boom");
    },
    (name: string, fields: EventFields): void => void seen.push([name, fields]),
  ];
  await callOperation(runtime(async () => json(200, {}), [], { listeners }), GET, { id: "o1" });
  assert.deepEqual(seen.map(([name]) => name), ["request.start", "sdkloom.listener_error", "request.end", "sdkloom.listener_error"]);
});

test("a tracer gets one span per call, its traceparent is sent and the span ends with the result", async () => {
  const seen: Seen[] = [];
  const started: { name: string; attributes: EventFields }[] = [];
  const ended: SpanResult[] = [];
  const tracer: Tracer = {
    startSpan(name, attributes): Span {
      started.push({ name, attributes });
      return { traceparent: formatTraceparent("0af7651916cd43dd8448eb211c80319c", "b7ad6b7169203331"), end: (result) => void ended.push(result) };
    },
  };
  let sent: string | undefined;
  const transport: Transport = async (request) => {
    sent = request.header("traceparent");
    return json(200, {});
  };
  await callOperation(runtime(transport, seen, { tracer }), GET, { id: "o1", key: "secret" });

  assert.equal(sent, "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01");
  assert.deepEqual(started, [{ name: "GET /orders/{id}", attributes: { "http.request.method": "GET", "url.full": "https://api.test/v1/orders/o1", "sdkloom.operation": "getOrder", "sdkloom.path": "/orders/{id}" } }]);
  assert.deepEqual(ended, [{ status: 200, attempts: 1, durationMs: 0 }]);
});

test("a traceparent the caller set is kept, and a tracer that throws never breaks the call", async () => {
  const seen: Seen[] = [];
  let sent: string | undefined;
  const transport: Transport = async (request) => {
    sent = request.header("traceparent");
    return json(200, {});
  };
  const mine = "00-11111111111111111111111111111111-2222222222222222-00";
  const traced: Tracer = { startSpan: () => ({ traceparent: newTraceparent(), end: () => undefined }) };
  await callOperation(runtime(transport, seen, { tracer: traced }), GET, { id: "o1" }, { headers: { traceparent: mine } });
  assert.equal(sent, mine);

  const broken: Tracer = {
    startSpan: () => {
      throw new Error("no collector");
    },
  };
  await callOperation(runtime(transport, seen, { tracer: broken }), GET, { id: "o1" });
  const ending: Tracer = { startSpan: () => ({ end: () => { throw new Error("end failed"); } }) };
  await callOperation(runtime(transport, seen, { tracer: ending }), GET, { id: "o1" });
  const reported = seen.filter(([name]) => name === "sdkloom.listener_error").map(([, fields]) => fields);
  assert.deepEqual(reported, [{ event: "tracer.startSpan", error: "no collector" }, { event: "tracer.end", error: "end failed" }]);
});

test("traceparent is formatted and parsed the W3C way", () => {
  assert.equal(formatTraceparent("0af7651916cd43dd8448eb211c80319c", "b7ad6b7169203331", false), "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-00");
  assert.deepEqual(parseTraceparent("00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01"), { traceId: "0af7651916cd43dd8448eb211c80319c", spanId: "b7ad6b7169203331", sampled: true });
  assert.equal(parseTraceparent("00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-00")?.sampled, false);
  // a newer version may append fields
  assert.ok(parseTraceparent("01-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01-extra"));
  const bad = [
    "",
    "garbage",
    "ff-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01",
    "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01-extra",
    "00-00000000000000000000000000000000-b7ad6b7169203331-01",
    "00-0af7651916cd43dd8448eb211c80319c-0000000000000000-01",
    "00-0AF7651916CD43DD8448EB211C80319C-b7ad6b7169203331-01",
    "00-0af7651916cd43dd8448eb211c8031-b7ad6b7169203331-01",
    "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-1",
  ];
  bad.forEach((value) => assert.equal(parseTraceparent(value), undefined, value));
  assert.throws(() => formatTraceparent("zz", "b7ad6b7169203331"), /trace id/);
  assert.throws(() => formatTraceparent("0af7651916cd43dd8448eb211c80319c", "0000000000000000"), /span id/);
  const made = parseTraceparent(newTraceparent());
  assert.equal(made?.traceId.length, 32);
  assert.ok(newTraceId() !== newTraceId());
  assert.equal(newSpanId().length, 16);
});

test("urls lose their query string and fragment", () => {
  assert.equal(safeUrl("https://a.test/x?key=secret#top"), "https://a.test/x");
  assert.equal(safeUrl("https://a.test/x"), "https://a.test/x");
});

test("logListener maps events to log levels", () => {
  const lines: string[] = [];
  const listener = logListener((level, message) => lines.push(`${level} ${message}`));
  ["request.start", "request.retry", "request.error", "request.end"].forEach((name) => listener(name, {}));
  assert.deepEqual(lines, ["info request.start", "warn request.retry", "error request.error", "info request.end"]);
});

test("the request id is the first of x-request-id, request-id and x-amzn-requestid, in any letter case", () => {
  const response = (...headers: [string, string][]): HttpResponse => new HttpResponse(500, headers, new Uint8Array());
  assert.equal(requestIdOf(response(["X-Amzn-RequestId", "c"], ["Request-Id", "b"], ["X-Request-ID", "a"])), "a");
  assert.equal(requestIdOf(response(["X-Amzn-RequestId", "c"], ["Request-Id", "b"])), "b");
  assert.equal(requestIdOf(response(["x-amzn-requestid", "c"])), "c");
  assert.equal(requestIdOf(response(["x-request-id", ""], ["request-id", "b"])), "b");
  assert.equal(requestIdOf(response()), undefined);
  assert.equal(new ApiError(500, null, response()).message, "ApiError: HTTP 500");
  assert.equal(new ApiError(404, null, response(["x-request-id", "r1"]), "NotFound").message, "NotFound: HTTP 404 (request id r1)");
});

test("every listener hears every event, in order, next to the ones that throw", async () => {
  const first: string[] = [];
  const second: string[] = [];
  const listeners = [(name: string) => void first.push(name), (name: string) => void second.push(name)];
  await callOperation(runtime(async () => json(200, {}), [], { listeners }), GET, { id: "o1" });
  assert.deepEqual(first, ["request.start", "request.end"]);
  assert.deepEqual(second, first);
});
