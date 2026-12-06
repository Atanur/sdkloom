// An async run must give the blocking run's outcome and requests, not only satisfy the scenario's expectations.

import { test } from "node:test";
import assert from "node:assert/strict";
import { observationDifferences, type Observation, type Received } from "../src/scenarios.ts";

const request = (url: string, body = ""): Received => ({ method: "POST", url, headers: { "content-type": "application/json" }, body });
const observed = (outcome: Observation["outcome"], ...requests: Received[]): Observation => ({ outcome, requests, ...(requests[0] === undefined ? {} : { received: requests[0] }) });
const OK = { ok: true as const, value: { id: "p1" } };

test("the same outcome and requests are no difference", () => {
  assert.deepEqual(observationDifferences(observed(OK, request("/a", "{}")), observed(OK, request("/a", "{}"))), []);
});

test("a different outcome, request count, URL or body is reported", () => {
  const blocking = observed(OK, request("/a", "1"), request("/b"));

  assert.match(observationDifferences(blocking, observed({ ok: false, error: "ApiError", message: "x" }, request("/a", "1"), request("/b"))).join("\n"), /async outcome .* differs/);
  assert.deepEqual(observationDifferences(blocking, observed(OK, request("/a", "1"))), ["the async client sent 1 requests, the blocking one 2"]);
  assert.match(observationDifferences(blocking, observed(OK, request("/a", "1"), request("/c"))).join("\n"), /async request 2 \(POST \/c\) differs from the blocking one \(POST \/b\)/);
  assert.match(observationDifferences(blocking, observed(OK, request("/a", "2"), request("/b"))).join("\n"), /async request 1/);
});

test("multipart bodies are compared by their parts, because the boundary is random", () => {
  const form = (boundary: string): Received => ({
    method: "POST",
    url: "/upload",
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
    body: `--${boundary}\r\nContent-Disposition: form-data; name="a"\r\n\r\n1\r\n--${boundary}--\r\n`,
  });

  assert.deepEqual(observationDifferences(observed(OK, form("xx")), observed(OK, form("yy"))), []);
});
