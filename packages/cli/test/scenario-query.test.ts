import assert from "node:assert/strict";
import { test } from "node:test";
import { judge, type Observation, type Scenario } from "../src/scenarios.ts";

const scenario = (expectRequest: Scenario["expectRequest"]): Scenario => ({
  id: "0001",
  name: "query",
  call: { op: "listRepos", args: {} },
  ...(expectRequest === undefined ? {} : { expectRequest }),
  respond: { status: 200 },
  expect: { equals: [] },
});

const observed = (url: string): Observation => ({ received: { method: "GET", url, headers: {}, body: "" }, outcome: { ok: true, value: [] } });

test("expectRequest.query is compared with the parsed query, apart from the path", () => {
  const expected = scenario({ method: "GET", path: "/repos", query: { per_page: "30", page: "2" } });
  assert.deepEqual(judge(expected, observed("/repos?page=2&per_page=30")), []);
});

test("a wrong or missing query value fails with both queries shown", () => {
  const expected = scenario({ method: "GET", path: "/repos", query: { per_page: "30" } });
  assert.deepEqual(judge(expected, observed("/repos?per_page=10")), ['request: expected query {"per_page":"30"}, got {"per_page":"10"}']);
  assert.deepEqual(judge(expected, observed("/repos")), ['request: expected query {"per_page":"30"}, got {}']);
});

test("an extra query parameter fails, and a repeated one is compared as a comma list", () => {
  const expected = scenario({ method: "GET", path: "/repos", query: { sort: "a,b" } });
  assert.deepEqual(judge(expected, observed("/repos?sort=a&sort=b")), []);
  assert.equal(judge(expected, observed("/repos?sort=a,b&x=1")).length, 1);
});

test("the path is compared without the query string when query is given", () => {
  const expected = scenario({ method: "GET", path: "/repos", query: {} });
  assert.deepEqual(judge(expected, observed("/orgs?x=1")), ["request: expected path /repos, got /orgs", 'request: expected query {}, got {"x":"1"}']);
});

test("without query, path still holds the whole target", () => {
  assert.deepEqual(judge(scenario({ method: "GET", path: "/repos?page=2" }), observed("/repos?page=2")), []);
  assert.equal(judge(scenario({ method: "GET", path: "/repos" }), observed("/repos?page=2")).length, 1);
});

const errorScenario = (error: string | undefined, respond: Scenario["respond"] = { status: 404 }): Scenario => ({
  id: "0002",
  name: "missing",
  call: { op: "getRepo", args: {} },
  respond,
  expect: error === undefined ? { equals: { id: 1 } } : { error },
});

test("a failure names the operation, the status served, the expected SDK error and what was observed", () => {
  const expected = errorScenario("NotFound");

  assert.deepEqual(judge(expected, { outcome: { ok: true, value: { id: 1 } } }), ['sdk result: expected error NotFound, got a result {"id":1} (operation getRepo, server responded 404)']);
  assert.deepEqual(judge(expected, { outcome: { ok: false, error: "Invalid", message: "bad body" } }), ["sdk result: expected error NotFound, got Invalid: bad body (operation getRepo, server responded 404)"]);
  assert.deepEqual(judge(expected, { outcome: { ok: false, error: "NotFound", message: "no repo" } }), []);
});

test("a result mismatch names the operation and every status served in order", () => {
  const expected = errorScenario(undefined, [{ status: 503 }, { status: 200 }]);

  assert.deepEqual(judge(expected, { outcome: { ok: false, error: "ApiError", message: "unavailable" } }), ["sdk result: expected a result, got ApiError: unavailable (operation getRepo, server responded 503, then 200)"]);
  assert.deepEqual(judge(expected, { outcome: { ok: true, value: { id: 2 } } }), ['wire response: expected result {"id":1}, got {"id":2} (operation getRepo, server responded 503, then 200)']);
});

test("a webhook or logic case has no operation to name", () => {
  const webhook: Scenario = { id: "w", name: "w", call: { op: "", args: {} }, respond: { status: 200 }, expect: { equals: true } };
  assert.deepEqual(judge(webhook, { outcome: { ok: true, value: false } }), ["wire response: expected result true, got false"]);
});
