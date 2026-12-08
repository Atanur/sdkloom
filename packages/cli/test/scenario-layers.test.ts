import assert from "node:assert/strict";
import { test } from "node:test";
import { judge, unobservedLayers, type Expectation, type Observation, type Scenario } from "../src/scenarios.ts";

const WIRE = { id: "c1", full_name: "Ada Lovelace" };
const DECODED = { id: "c1", fullName: "Ada Lovelace" };

const scenario = (expect: Expectation, extra: Partial<Scenario> = {}): Scenario => ({
  id: "0001-layers",
  name: "layers",
  call: { op: "getCustomer", args: {} },
  expectRequest: { method: "GET", path: "/customers/c1" },
  respond: { status: 200, json: WIRE },
  expect,
  ...extra,
});

const observed = (overrides: Partial<Observation> = {}): Observation => ({
  received: { method: "GET", url: "/customers/c1", headers: {}, body: "" },
  outcome: { ok: true, value: WIRE },
  decoded: DECODED,
  ...overrides,
});

const withoutDecoded = (observation: Observation): Observation => {
  const { decoded: _decoded, ...rest } = observation;
  return rest;
};

const layersOf = (problems: readonly string[]): string[] => problems.map((problem) => problem.split(":")[0] ?? "");

test("wire asserts the result re-encoded under the API's names", () => {
  assert.deepEqual(judge(scenario({ wire: WIRE }), observed()), []);
  assert.deepEqual(judge(scenario({ wire: DECODED }), observed()), [`wire response: expected result ${JSON.stringify(DECODED)}, got ${JSON.stringify(WIRE)} (operation getCustomer, server responded 200)`]);
});

test("equals is the older name of wire", () => {
  assert.deepEqual(judge(scenario({ equals: WIRE }), observed()), []);
  assert.deepEqual(judge(scenario({ equals: DECODED }), observed()), judge(scenario({ wire: DECODED }), observed()));
});

test("decoded asserts the result under the SDK's field names", () => {
  assert.deepEqual(judge(scenario({ decoded: DECODED }), observed()), []);
  assert.deepEqual(judge(scenario({ decoded: WIRE }), observed()), [`decoded result: expected result ${JSON.stringify(WIRE)}, got ${JSON.stringify(DECODED)} (operation getCustomer, server responded 200)`]);
});

test("a decoder that leaves a wire alias in place passes wire and fails decoded", () => {
  // Decoding to the wrong field name still re-encodes to the same JSON; only the decoded layer shows it.
  const undecoded = observed({ decoded: WIRE });
  assert.deepEqual(judge(scenario({ wire: WIRE }), undecoded), []);
  assert.deepEqual(judge(scenario({ decoded: DECODED }), undecoded), [`decoded result: expected result ${JSON.stringify(DECODED)}, got ${JSON.stringify(WIRE)} (operation getCustomer, server responded 200)`]);
});

test("wire and decoded together are both compared; each failure names its own layer", () => {
  const both = scenario({ wire: WIRE, decoded: DECODED });
  assert.deepEqual(judge(both, observed()), []);
  assert.deepEqual(layersOf(judge(both, observed({ decoded: { id: "c1", fullName: "Someone Else" } }))), ["decoded result"]);
  assert.deepEqual(layersOf(judge(both, observed({ outcome: { ok: true, value: { id: "c1", full_name: "Someone Else" } } }))), ["wire response"]);
  assert.deepEqual(layersOf(judge(both, observed({ outcome: { ok: true, value: {} }, decoded: {} }))), ["wire response", "decoded result"]);
});

test("null is a result: an operation without one", () => {
  const empty = observed({ outcome: { ok: true, value: null }, decoded: null });
  assert.deepEqual(judge(scenario({ wire: null, decoded: null }), empty), []);
  assert.equal(judge(scenario({ decoded: null }), observed()).length, 1);
});

test("a request problem is named as the request layer, whatever the result layers say", () => {
  const wrongPath = observed({ received: { method: "GET", url: "/customers/c2", headers: {}, body: "" } });
  assert.deepEqual(judge(scenario({ wire: WIRE, decoded: DECODED }), wrongPath), ["request: expected path /customers/c1, got /customers/c2"]);
  assert.deepEqual(judge(scenario({ wire: WIRE }), { outcome: { ok: true, value: WIRE } }), ["request: no request reached the server"]);
});

test("every request of a multi-request call is named by its position", () => {
  const { expectRequest: _single, ...base } = scenario({ wire: [] });
  const paged: Scenario = { ...base, expectRequests: [{ method: "GET", path: "/a" }, { method: "GET", path: "/b" }] };
  const one: Observation = { requests: [{ method: "GET", url: "/a", headers: {}, body: "" }], outcome: { ok: true, value: [] } };
  assert.deepEqual(judge(paged, one), ["request: expected 2 requests, got 1", "request 2: no request reached the server"]);
});

test("an expected error is judged on the sdk result, and a failed call has no result layers", () => {
  const failed = withoutDecoded(observed({ outcome: { ok: false, error: "NotFound", message: "no" } }));
  assert.deepEqual(judge(scenario({ error: "NotFound" }), failed), []);
  assert.deepEqual(judge(scenario({ error: "Other" }), failed), ["sdk result: expected error Other, got NotFound: no (operation getCustomer, server responded 200)"]);
  assert.deepEqual(judge(scenario({ error: "NotFound" }), observed()), [`sdk result: expected error NotFound, got a result ${JSON.stringify(WIRE)} (operation getCustomer, server responded 200)`]);
  assert.deepEqual(judge(scenario({ wire: WIRE, decoded: DECODED }), failed), ["sdk result: expected a result, got NotFound: no (operation getCustomer, server responded 200)"]);
});

test("a harness that does not report the decoded result leaves that layer unobserved, not failed", () => {
  const silent = withoutDecoded(observed());
  const both = scenario({ wire: WIRE, decoded: DECODED });
  assert.deepEqual(judge(both, silent), []);
  assert.deepEqual(unobservedLayers(both, silent), ["decoded result"]);
  assert.deepEqual(unobservedLayers(scenario({ wire: WIRE }), silent), []);
  assert.deepEqual(unobservedLayers(both, observed()), []);
  assert.deepEqual(unobservedLayers(scenario({ error: "X" }), silent), []);
  // The wire layer is still judged where the decoded one cannot be.
  assert.deepEqual(layersOf(judge(scenario({ wire: DECODED, decoded: DECODED }), silent)), ["wire response"]);
});

test("a 64-bit integer is compared with every digit: a double that rounds to the same number is a different value", () => {
  const exact = { id: 9007199254740993n, max: 9223372036854775807n };
  const rounded = { id: 9007199254740992n, max: 9223372036854775806n };
  const ledger = scenario({ wire: exact }, { respond: { status: 200, json: exact } });

  assert.deepEqual(judge(ledger, observed({ outcome: { ok: true, value: exact }, decoded: exact })), []);
  assert.equal(judge(ledger, observed({ outcome: { ok: true, value: rounded }, decoded: rounded })).length, 1);
  assert.match(judge(ledger, observed({ outcome: { ok: true, value: rounded }, decoded: rounded }))[0] ?? "", /expected result \{"id":9007199254740993,"max":9223372036854775807\}, got \{"id":9007199254740992,"max":9223372036854775806\}/);
});

test("a request body is read with every digit before it is compared", () => {
  const expected = scenario({ wire: [] }, { expectRequest: { method: "POST", path: "/ledgers", json: { id: 9007199254740993n } } });
  const sent = (body: string): Observation => observed({ received: { method: "POST", url: "/ledgers", headers: {}, body }, outcome: { ok: true, value: [] } });

  assert.deepEqual(judge(expected, sent('{"id":9007199254740993}')), []);
  assert.equal(judge(expected, sent('{"id":9007199254740992}')).length, 1);
});

test("a form request is compared as decoded fields in order, and its raw text character for character", () => {
  const form = scenario(
    { wire: null },
    { expectRequest: { method: "POST", path: "/oauth/token", text: "a=1+2&b=%C3%BC&b=x", form: [{ name: "a", value: "1 2" }, { name: "b", value: "ü" }, { name: "b", value: "x" }] } },
  );
  const received = (body: string): Observation => observed({ received: { method: "POST", url: "/oauth/token", headers: {}, body }, outcome: { ok: true, value: null } });

  assert.deepEqual(judge(form, received("a=1+2&b=%C3%BC&b=x")), []);
  const problems = judge(form, received("b=x&a=1+2"));
  assert.equal(problems.length, 2);
  assert.match(problems[0] ?? "", /expected request body "a=1\+2&b=%C3%BC&b=x", got "b=x&a=1\+2"/);
  assert.match(problems[1] ?? "", /expected form fields/);
});
