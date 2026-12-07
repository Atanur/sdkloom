// @requirement SDKL-HTTP-001
// @requirement SDKL-HTTP-003
// @requirement SDKL-ERR-001
import { test } from "node:test";
import assert from "node:assert/strict";
import { inspect } from "node:util";
import { entry } from "../src/client.ts";
import { ApiError } from "../src/errors.ts";
import { HttpRequest, HttpResponse, REDACTED, redactHeaders } from "../src/http.ts";
import { redactFields } from "../src/models.ts";

const SENTINEL = "sk_live_SENTINEL_9f2c";
const HEADERS: readonly (readonly [string, string])[] = [
  ["Authorization", `Bearer ${SENTINEL}`],
  ["COOKIE", `sid=${SENTINEL}`],
  ["Set-Cookie", `sid=${SENTINEL}`],
  ["Proxy-Authorization", `Basic ${SENTINEL}`],
  ["X-API-KEY", SENTINEL],
  ["Accept", "application/json"],
];

function formats(value: unknown): string[] {
  return [inspect(value, { depth: 6 }), JSON.stringify(value), String(value), `${JSON.stringify([value])}`];
}

test("redactHeaders hides the value of every credential header whatever its case and keeps the rest", () => {
  const redacted = redactHeaders(HEADERS);

  assert.deepEqual(redacted.map(([, value]) => value), [REDACTED, REDACTED, REDACTED, REDACTED, REDACTED, "application/json"]);
  assert.deepEqual(redacted.map(([name]) => name), HEADERS.map(([name]) => name));
});

test("a request never shows its credentials, in console.log, JSON or a string", () => {
  const request = new HttpRequest("GET", "https://a.test/x", HEADERS, new TextEncoder().encode("body"));

  for (const text of formats(request)) {
    assert.ok(!text.includes(SENTINEL), text);
    assert.ok(text.includes(REDACTED), text);
    assert.ok(text.includes("application/json"), text);
  }
  assert.equal(request.header("authorization"), `Bearer ${SENTINEL}`);
});

test("a response and an ApiError never show credentials", () => {
  const response = new HttpResponse(401, HEADERS, new TextEncoder().encode("{}"));
  const error = new ApiError(401, undefined, response);

  for (const text of [...formats(response), ...formats(error), inspect(error, { depth: 6 }), JSON.stringify(error)]) {
    assert.ok(!text.includes(SENTINEL), text);
  }
  assert.ok(!error.message.includes(SENTINEL));
  assert.ok(inspect(error, { depth: 6 }).includes(REDACTED));
  assert.equal(error.response.header("x-api-key"), SENTINEL);
});

test("a model keeps its data but console.log shows [REDACTED] for its secret fields", () => {
  const model = redactFields({ label: "main", token: SENTINEL, backups: [SENTINEL], extra: undefined }, ["token", "backups", "extra"]);
  const text = inspect(model);

  assert.ok(!text.includes(SENTINEL), text);
  assert.ok(text.includes(REDACTED) && text.includes("main"), text);
  assert.ok(text.includes("extra: undefined"), text);
  assert.deepEqual({ ...model }, { label: "main", token: SENTINEL, backups: [SENTINEL], extra: undefined });
  assert.equal(JSON.parse(JSON.stringify(model)).token, SENTINEL);
});

test("a middleware reads its configuration but console.log and JSON.stringify of it show [REDACTED]", async () => {
  let seen: { apiKey: string } | undefined;
  const bound = entry("bearer", async (request, next, ctx: { config: { apiKey: string } }) => {
    seen = ctx.config;
    return next(request);
  }, { apiKey: SENTINEL });
  await bound.run(new HttpRequest("GET", "https://a.test/"), async () => new HttpResponse(200, [], new Uint8Array()), {} as never);

  assert.equal(seen?.apiKey, SENTINEL);
  assert.equal(inspect(seen), REDACTED);
  assert.equal(JSON.stringify({ config: seen }), `{"config":"${REDACTED}"}`);
});
