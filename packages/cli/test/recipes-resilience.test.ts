// Behaviour of the resilience and observability recipes (requestId, rateLimit, circuitBreaker), run in TypeScript with
// testMiddleware; "every recipe is inside the subset" in recipes.test.ts transpiles them to the other five languages.

import { test } from "node:test";
import assert from "node:assert/strict";
import { testMiddleware } from "@sdkloom/core";
import { circuitBreaker } from "../recipes/circuitBreaker.ts";
import { rateLimit } from "../recipes/rateLimit.ts";
import { requestId } from "../recipes/requestId.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

test("requestId sends a random id, keeps one the caller set, and reports it with the status", async () => {
  const fresh = await testMiddleware(requestId, { answers: [{ status: 200 }] });
  const kept = await testMiddleware(requestId, { request: { headers: [["X-Request-Id", "abc"]] }, answers: [{ status: 404 }] });
  const named = await testMiddleware(requestId, { config: { requestIdHeader: "x-correlation-id" }, answers: [{ status: 200 }] });

  assert.match(fresh.requests[0]?.header("x-request-id") ?? "", UUID);
  assert.deepEqual(kept.events, [{ name: "http.request-id", fields: { operation: "testOperation", requestId: "abc", status: 404 } }]);
  assert.match(named.requests[0]?.header("x-correlation-id") ?? "", UUID);
});

test("rateLimit waits for the window to reset once no requests are left, and only then", async () => {
  const exhausted = await testMiddleware(rateLimit, { answers: [{ status: 200, headers: [["X-RateLimit-Remaining", "0"], ["X-RateLimit-Reset", "2"]] }] });
  const next = await testMiddleware(rateLimit, { after: exhausted, advanceMs: 500, answers: [{ status: 200, headers: [["X-RateLimit-Remaining", "9"]] }] });
  const free = await testMiddleware(rateLimit, { after: next, answers: [{ status: 200 }] });

  assert.deepEqual(exhausted.events, []);
  assert.deepEqual(next.events, [{ name: "rate-limit.wait", fields: { operation: "testOperation", waitMs: 1500 } }]);
  assert.equal(next.clock, 2000);
  assert.deepEqual(free.events, []);
  assert.equal(free.clock, 2000);
});

test("rateLimit caps the wait, ignores a missing reset, and reads the header names it is given", async () => {
  const far = await testMiddleware(rateLimit, { config: { rateLimitMaxWaitMs: 1000 }, answers: [{ status: 200, headers: [["x-ratelimit-remaining", "0"], ["x-ratelimit-reset", "3600"]] }] });
  const capped = await testMiddleware(rateLimit, { after: far, config: { rateLimitMaxWaitMs: 1000 }, answers: [{ status: 200 }] });
  const noReset = await testMiddleware(rateLimit, { answers: [{ status: 200, headers: [["x-ratelimit-remaining", "0"]] }] });
  const afterNoReset = await testMiddleware(rateLimit, { after: noReset, answers: [{ status: 200 }] });
  const custom = await testMiddleware(rateLimit, { config: { rateLimitRemainingHeader: "ratelimit-remaining", rateLimitResetHeader: "ratelimit-reset" }, answers: [{ status: 200, headers: [["RateLimit-Remaining", "0"], ["RateLimit-Reset", "1"]] }] });
  const customNext = await testMiddleware(rateLimit, { after: custom, config: { rateLimitRemainingHeader: "ratelimit-remaining", rateLimitResetHeader: "ratelimit-reset" }, answers: [{ status: 200 }] });

  assert.equal(capped.events[0]?.fields["waitMs"], 1000);
  assert.deepEqual(afterNoReset.events, []);
  assert.equal(customNext.events[0]?.fields["waitMs"], 1000);
});

test("circuitBreaker opens after the threshold of 5xx answers in a row, fails fast, and closes after the cooldown", async () => {
  const config = { circuitFailureThreshold: 2, circuitCooldownMs: 1000 };
  const first = await testMiddleware(circuitBreaker, { config, answers: [{ status: 503 }] });
  const second = await testMiddleware(circuitBreaker, { after: first, config, answers: [{ status: 500 }] });
  const rejected = await testMiddleware(circuitBreaker, { after: second, config, answers: [{ status: 200 }] });
  const reopened = await testMiddleware(circuitBreaker, { after: rejected, advanceMs: 1000, config, answers: [{ status: 200 }] });

  assert.equal(first.response?.status, 503);
  assert.deepEqual(second.events, [{ name: "circuit.open", fields: { operation: "testOperation", failures: 2, cooldownMs: 1000 } }]);
  assert.equal(rejected.requests.length, 0, "an open circuit does not reach the API");
  assert.match(String((rejected.error as Error | undefined)?.message), /circuitBreaker: the API failed 2 times in a row/);
  assert.equal(reopened.response?.status, 200);
});

test("circuitBreaker counts only failures in a row: a success in between resets the count", async () => {
  const config = { circuitFailureThreshold: 2 };
  const failed = await testMiddleware(circuitBreaker, { config, answers: [{ status: 500 }] });
  const ok = await testMiddleware(circuitBreaker, { after: failed, config, answers: [{ status: 404 }] });
  const failedAgain = await testMiddleware(circuitBreaker, { after: ok, config, answers: [{ status: 500 }] });
  const stillClosed = await testMiddleware(circuitBreaker, { after: failedAgain, config, answers: [{ status: 200 }] });

  assert.deepEqual(failedAgain.events, []);
  assert.equal(stillClosed.response?.status, 200);
  assert.equal(stillClosed.error, undefined);
});
