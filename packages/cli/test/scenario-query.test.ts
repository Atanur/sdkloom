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
