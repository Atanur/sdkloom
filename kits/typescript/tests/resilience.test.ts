// @requirement SDKL-HTTP-014
// @requirement SDKL-RETRY-001
// @requirement SDKL-RETRY-002
// @requirement SDKL-RETRY-003
// @requirement SDKL-ERR-004
// @requirement SDKL-CALL-001
// @requirement SDKL-LIFE-002
import { test } from "node:test";
import assert from "node:assert/strict";
import { callOperation, type ClientRuntime, entry } from "../src/client.ts";
import { createState, type Clock } from "../src/context.ts";
import { ApiError, TransportError } from "../src/errors.ts";
import { HttpRequest, HttpResponse } from "../src/http.ts";
import { followRedirects, parseRetryAfter, redirectedRequest, resolvePolicy, retryDelayMs, sendWithRetries } from "../src/resilience.ts";
import type { Transport } from "../src/transport.ts";

const NOW = Date.parse("Wed, 21 Oct 2015 07:28:00 GMT");

function fakeClock(): Clock & { readonly slept: number[] } {
  const slept: number[] = [];
  return { slept, now: () => NOW, sleep: async (ms) => void slept.push(ms) };
}

function answer(status: number, headers: readonly (readonly [string, string])[] = []): HttpResponse {
  return new HttpResponse(status, headers, new Uint8Array());
}

/** A send that answers in order (the last repeats) and records every request. */
function script(answers: readonly (HttpResponse | Error)[]): { readonly sent: HttpRequest[]; readonly send: (request: HttpRequest) => Promise<HttpResponse> } {
  const sent: HttpRequest[] = [];
  return {
    sent,
    send: async (request) => {
      const next = answers[Math.min(sent.length, answers.length - 1)];
      sent.push(request);
      if (next instanceof Error) throw next;
      return next as HttpResponse;
    },
  };
}

const FAST = { maxRetries: 2, initialDelayMs: 100, jitter: false } as const;

test("ApiError marks 408, 429 and 5xx retryable and TransportError every reason but a cancellation", () => {
  const retryable = [408, 418, 429, 500, 503].map((status) => new ApiError(status, undefined, answer(status)).retryable);

  assert.deepEqual(retryable, [true, false, true, true, true]);
  assert.deepEqual(
    (["network", "timeout", "aborted"] as const).map((reason) => new TransportError(reason).retryable),
    [true, true, false],
  );
});

test("Retry-After is read as delta-seconds or as an HTTP-date relative to the clock", () => {
  assert.equal(parseRetryAfter("120", NOW), 120_000);
  assert.equal(parseRetryAfter("Wed, 21 Oct 2015 07:28:30 GMT", NOW), 30_000);
  assert.equal(parseRetryAfter("Wed, 21 Oct 2015 07:00:00 GMT", NOW), 0);
  assert.equal(parseRetryAfter("soon", NOW), undefined);
  assert.equal(parseRetryAfter("-5", NOW), undefined);
  assert.equal(parseRetryAfter(undefined, NOW), undefined);
});

test("the backoff doubles up to maxDelayMs, jitter stays within half of it, and Retry-After is capped", () => {
  const policy = resolvePolicy({ initialDelayMs: 100, maxDelayMs: 300, jitter: false });

  assert.deepEqual([1, 2, 3, 4].map((attempt) => retryDelayMs(policy, attempt, undefined, NOW)), [100, 200, 300, 300]);
  assert.equal(retryDelayMs({ ...policy, jitter: true }, 2, undefined, NOW, () => 0), 100);
  assert.equal(retryDelayMs({ ...policy, jitter: true }, 2, undefined, NOW, () => 0.999), 199.9);
  assert.equal(retryDelayMs(policy, 1, answer(429, [["retry-after", "60"]]), NOW), 300);
});

test("retries are off by default", async () => {
  const { sent, send } = script([answer(503), answer(200)]);

  const response = await sendWithRetries(new HttpRequest("GET", "https://api.test/a"), send, { policy: undefined, clock: fakeClock() });

  assert.equal(response.status, 503);
  assert.equal(sent.length, 1);
});

test("a GET answered 503 is retried after the backoff, and Retry-After replaces it", async () => {
  const clock = fakeClock();
  const { sent, send } = script([answer(503), answer(429, [["retry-after", "1"]]), answer(200)]);

  const response = await sendWithRetries(new HttpRequest("GET", "https://api.test/a"), send, { policy: FAST, clock });

  assert.equal(response.status, 200);
  assert.equal(sent.length, 3);
  assert.deepEqual(clock.slept, [100, 1000]);
});

test("after maxRetries the last response is returned and a 4xx is never retried", async () => {
  const exhausted = script([answer(503)]);
  const clientError = script([answer(404), answer(200)]);

  const last = await sendWithRetries(new HttpRequest("GET", "https://api.test/a"), exhausted.send, { policy: FAST, clock: fakeClock() });
  const notFound = await sendWithRetries(new HttpRequest("GET", "https://api.test/a"), clientError.send, { policy: FAST, clock: fakeClock() });

  assert.equal(last.status, 503);
  assert.equal(exhausted.sent.length, 3);
  assert.equal(notFound.status, 404);
  assert.equal(clientError.sent.length, 1);
});

test("network errors and timeouts are retried, a cancellation is not", async () => {
  const flaky = script([new TransportError("network"), new TransportError("timeout"), answer(200)]);
  const cancelled = script([new TransportError("aborted"), answer(200)]);

  const response = await sendWithRetries(new HttpRequest("GET", "https://api.test/a"), flaky.send, { policy: FAST, clock: fakeClock() });
  await assert.rejects(sendWithRetries(new HttpRequest("GET", "https://api.test/a"), cancelled.send, { policy: FAST, clock: fakeClock() }), (error: unknown) => error instanceof TransportError && error.reason === "aborted");

  assert.equal(response.status, 200);
  assert.equal(flaky.sent.length, 3);
  assert.equal(cancelled.sent.length, 1);
});

test("a POST is retried only with an idempotency key, which is the same on every attempt", async () => {
  const post = (): HttpRequest => new HttpRequest("POST", "https://api.test/a", [], new TextEncoder().encode("{}"));
  const plain = script([answer(503), answer(200)]);
  const withKey = script([answer(503), answer(200)]);
  const auto = script([answer(503), answer(200)]);
  const forced = script([answer(503), answer(200)]);

  await sendWithRetries(post(), plain.send, { policy: FAST, clock: fakeClock() });
  await sendWithRetries(post(), withKey.send, { policy: FAST, clock: fakeClock(), idempotencyKey: "k-1" });
  await sendWithRetries(post(), auto.send, { policy: { ...FAST, autoIdempotencyKey: true }, clock: fakeClock() });
  await sendWithRetries(post(), forced.send, { policy: { ...FAST, retryNonIdempotent: true }, clock: fakeClock() });

  assert.equal(plain.sent.length, 1);
  assert.deepEqual(withKey.sent.map((request) => request.header("idempotency-key")), ["k-1", "k-1"]);
  const keys = auto.sent.map((request) => request.header("idempotency-key"));
  assert.equal(keys.length, 2);
  assert.match(keys[0] ?? "", /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(keys[0], keys[1]);
  assert.equal(forced.sent.length, 2);
  assert.equal(forced.sent[1]?.header("idempotency-key"), undefined);
});

test("a cancelled call stops waiting for its retry", async () => {
  const controller = new AbortController();
  const clock: Clock = { now: () => NOW, sleep: () => new Promise(() => undefined) };
  const { send } = script([answer(503), answer(200)]);

  const pending = sendWithRetries(new HttpRequest("GET", "https://api.test/a"), send, { policy: FAST, clock, signal: controller.signal });
  await new Promise<void>((resolve) => setTimeout(() => resolve(), 5));
  controller.abort();

  await assert.rejects(pending, (error: unknown) => error instanceof TransportError && error.reason === "aborted");
});

test("a same-origin redirect keeps every header and resolves Location against the request URL", () => {
  const request = new HttpRequest("GET", "https://api.test/v1/items/1", [["Authorization", "Bearer t"], ["x-stamp", "s"]]);

  const next = redirectedRequest(request, answer(302, [["location", "../other?x=1"]]));

  assert.equal(next?.url, "https://api.test/v1/other?x=1");
  assert.equal(next?.method, "GET");
  assert.deepEqual(next?.headers, request.headers);
});

test("a redirect to another origin drops Authorization, Cookie and Proxy-Authorization", () => {
  const headers: [string, string][] = [["Authorization", "Bearer t"], ["COOKIE", "a=1"], ["proxy-authorization", "Basic x"], ["x-stamp", "s"]];
  const request = new HttpRequest("GET", "https://api.test/a", headers);

  const otherHost = redirectedRequest(request, answer(301, [["location", "https://evil.test/a"]]));
  const otherPort = redirectedRequest(request, answer(307, [["location", "https://api.test:8443/a"]]));
  const defaultPort = redirectedRequest(request, answer(307, [["location", "https://API.test:443/b"]]));

  assert.deepEqual(otherHost?.headers, [["x-stamp", "s"]]);
  assert.deepEqual(otherPort?.headers, [["x-stamp", "s"]]);
  assert.equal(defaultPort?.headers.length, 4);
});

test("303, and 301 or 302 after a POST, become a GET without a body; 307 and 308 keep both", () => {
  const body = new TextEncoder().encode("{}");
  const post = new HttpRequest("POST", "https://api.test/a", [["content-type", "application/json"], ["x-stamp", "s"]], body);

  const seeOther = redirectedRequest(post, answer(303, [["location", "/b"]]));
  const found = redirectedRequest(post, answer(302, [["location", "/b"]]));
  const temporary = redirectedRequest(post, answer(307, [["location", "/b"]]));
  const permanent = redirectedRequest(post, answer(308, [["location", "/b"]]));

  for (const next of [seeOther, found]) {
    assert.equal(next?.method, "GET");
    assert.equal(next?.body, undefined);
    assert.deepEqual(next?.headers, [["x-stamp", "s"]]);
  }
  for (const next of [temporary, permanent]) {
    assert.equal(next?.method, "POST");
    assert.equal(next?.body, body);
  }
});

test("https is never redirected to http, and a redirect without Location is the response", () => {
  const request = new HttpRequest("GET", "https://api.test/a");

  assert.equal(redirectedRequest(request, answer(302, [["location", "http://api.test/a"]])), undefined);
  assert.equal(redirectedRequest(request, answer(302)), undefined);
  assert.equal(redirectedRequest(request, answer(304, [["location", "/b"]])), undefined);
});

test("redirects are followed up to the limit; then the last 3xx is the response", async () => {
  const loop = script([answer(302, [["location", "/again"]])]);

  const response = await followRedirects(new HttpRequest("GET", "https://api.test/a"), loop.send, 2);
  const off = await followRedirects(new HttpRequest("GET", "https://api.test/a"), script([answer(302, [["location", "/b"]])]).send, 0);

  assert.equal(response.status, 302);
  assert.deepEqual(loop.sent.map((request) => request.url), ["https://api.test/a", "https://api.test/again", "https://api.test/again"]);
  assert.equal(off.status, 302);
});

function runtime(transport: Transport, overrides: Partial<ClientRuntime> = {}): ClientRuntime {
  const clock = fakeClock();
  return { baseUrl: "https://api.test/v1", transport, middleware: [], registry: {}, userMiddleware: [], clock, state: createState(clock), listeners: [], timeoutMs: 30_000, ...overrides };
}

const GET_THING = { name: "getThing", method: "GET", path: "/things", params: [], result: "json", errors: {}, use: [] } as const;
const CREATE_THING = { name: "createThing", method: "POST", path: "/things", params: [], body: "json", result: "json", errors: {}, use: [] } as const;

function json(status: number, value: unknown, headers: readonly (readonly [string, string])[] = []): HttpResponse {
  return new HttpResponse(status, headers, new TextEncoder().encode(JSON.stringify(value)));
}

test("a call retries with the client's policy, middleware runs once, and every attempt is observed", async () => {
  const { sent, send } = script([json(503, {}), json(200, { ok: true })]);
  const events: string[] = [];
  let runs = 0;
  const counter = entry("counter", async (request, next) => {
    runs += 1;
    return next(request.withHeader("authorization", "Bearer t"));
  }, {});

  const result = await callOperation(runtime(send, { retry: FAST, middleware: [counter], listeners: [(name) => events.push(name)] }), GET_THING, {});

  assert.deepEqual(result.data, { ok: true });
  assert.equal(runs, 1);
  assert.equal(sent.length, 2);
  assert.deepEqual(events, ["request.start", "request.retry", "request.end"]);
});

test("call options replace the client's retry policy and send the idempotency key", async () => {
  const off = script([json(503, {}), json(200, {})]);
  const keyed = script([json(503, {}), json(201, { id: "t1" })]);

  await assert.rejects(callOperation(runtime(off.send, { retry: FAST }), GET_THING, {}, { retry: { maxRetries: 0 } }), (error: unknown) => error instanceof ApiError);
  const created = await callOperation(runtime(keyed.send), CREATE_THING, { body: {} }, { retry: FAST, idempotencyKey: "order-7" });

  assert.equal(off.sent.length, 1);
  assert.deepEqual(created.data, { id: "t1" });
  assert.deepEqual(keyed.sent.map((request) => request.header("idempotency-key")), ["order-7", "order-7"]);
});

test("a call follows a redirect with the headers middleware added, but not to another origin", async () => {
  const { sent, send } = script([json(302, {}, [["location", "https://cdn.test/things"]]), json(200, [])]);
  const auth = entry("auth", async (request, next) => next(request.withHeader("authorization", "Bearer t").withHeader("x-stamp", "s")), {});

  await callOperation(runtime(send, { middleware: [auth] }), GET_THING, {});
  const blocked = script([json(302, {}, [["location", "/elsewhere"]])]);
  await assert.rejects(callOperation(runtime(blocked.send, { maxRedirects: 0 }), GET_THING, {}), (error: unknown) => error instanceof ApiError && error.status === 302);

  assert.equal(sent[0]?.header("authorization"), "Bearer t");
  assert.equal(sent[1]?.url, "https://cdn.test/things");
  assert.equal(sent[1]?.header("authorization"), undefined);
  assert.equal(sent[1]?.header("x-stamp"), "s");
  assert.equal(blocked.sent.length, 1);
});

test("middleware sees the call's timeout and signal", async () => {
  const controller = new AbortController();
  const seen: unknown[] = [];
  const spy = entry("spy", async (request, next, ctx) => {
    seen.push(ctx.timeoutMs, ctx.signal);
    return next(request);
  }, {});

  await callOperation(runtime(async () => json(200, {}), { middleware: [spy] }), GET_THING, {}, { timeoutMs: 1234, signal: controller.signal });

  assert.deepEqual(seen, [1234, controller.signal]);
});
