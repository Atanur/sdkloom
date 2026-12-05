import { test } from "node:test";
import assert from "node:assert/strict";
import { middleware, t, testMiddleware } from "../src/index.ts";

const auth = middleware("auth", { config: { token: t.secret() } }, async (req, next, ctx) => {
  const cached = ctx.state.get("seen");
  ctx.state.set("seen", true, { ttlMs: 100 });
  ctx.emit("auth", { cached: cached === true, sdk: ctx.sdk.language, op: ctx.operation.name });
  await ctx.clock.sleep(5);
  const first = await next(req.withHeader("authorization", `Bearer ${ctx.config.token}`));
  if (first.status !== 401) return first;
  const answer = await ctx.send(ctx.request("POST", "https://auth.test/refresh"));
  const body = (await answer.json()) as { token: string };
  return next(req.withHeader("authorization", `Bearer ${body.token}`).withoutHeader("x-old").withUrl(`${req.url}?retry=1`));
});

test("runs a middleware alone and records what it did", async () => {
  const run = await testMiddleware(auth, {
    config: { token: "t1" },
    request: { method: "GET", url: "https://api.test/things", headers: [["x-old", "1"]] },
    answers: [{ status: 401 }, { status: 200, json: { ok: true } }],
    sendAnswers: [{ status: 200, json: { token: "t2" } }],
    sdk: { name: "acme", version: "1.0.0", language: "python" },
  });

  assert.equal(run.response?.status, 200);
  assert.deepEqual(await run.response?.json(), { ok: true });
  assert.deepEqual(
    run.requests.map((request) => [request.url, request.header("authorization"), request.header("x-old")]),
    [["https://api.test/things", "Bearer t1", "1"], ["https://api.test/things?retry=1", "Bearer t2", undefined]],
  );
  assert.deepEqual(run.sent.map((request) => `${request.method} ${request.url}`), ["POST https://auth.test/refresh"]);
  assert.deepEqual(run.events, [{ name: "auth", fields: { cached: false, sdk: "python", op: "testOperation" } }]);
  assert.equal(run.clock, 5);
  assert.equal(run.error, undefined);
});

test("state and the clock carry over between runs; errors are captured", async () => {
  const first = await testMiddleware(auth, { config: { token: "t" }, answers: [{ status: 200 }] });
  const second = await testMiddleware(auth, { config: { token: "t" }, answers: [{ status: 200 }], after: first });
  const later = await testMiddleware(auth, { config: { token: "t" }, answers: [{ status: 200 }], after: second, advanceMs: 100 });
  const failing = await testMiddleware(auth, { config: { token: "t" }, answers: [{ status: 401 }] });

  assert.deepEqual([first, second, later].map((run) => run.events[0]?.fields["cached"]), [false, true, false]);
  assert.equal(later.clock, 115);
  assert.match(String(failing.error), /no answer left for ctx\.send/);
  assert.equal(failing.response, undefined);
});
