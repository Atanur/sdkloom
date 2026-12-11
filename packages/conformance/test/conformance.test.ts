import { test } from "node:test";
import assert from "node:assert/strict";
import { renderMatrix, validateCase, validateIndex, validateNotApplicable } from "../src/index.ts";

type Loose = { [key: string]: any };

function validCase(): Loose {
  return {
    id: "0001-get-path-param",
    name: "path parameters are percent-encoded",
    level: "MUST",
    requirements: ["SDKL-HTTP-001"],
    call: { op: "getOrder", args: { id: "a b" } },
    expectRequest: { method: "GET", path: "/orders/a%20b", headers: { accept: "application/json" } },
    respond: { status: 200, json: { id: "a b" } },
    expect: { equals: { id: "a b" } },
  };
}

function caseIssues(change: (value: Loose) => void): string[] {
  const value = validCase();
  change(value);
  return validateCase(value);
}

test("a valid case has no issues", () => {
  assert.deepEqual(validateCase(validCase()), []);
});

test("a case may expect an error instead of a value", () => {
  assert.deepEqual(
    caseIssues((value) => {
      value.expect = { error: "NotFound" };
      delete value.expectRequest;
    }),
    [],
  );
});

function webhookCase(change: (webhook: Loose) => void = () => {}): string[] {
  return caseIssues((value) => {
    delete value.call;
    delete value.expectRequest;
    delete value.respond;
    value.webhook = { name: "paymentEvents", secret: "whsec_a", headers: { "webhook-id": "msg_1" }, body: "{}", now: 1764928800 };
    change(value.webhook);
  });
}

test("a webhook case has one secret or a non-empty list of them (rotation)", () => {
  assert.deepEqual(webhookCase(), []);
  assert.deepEqual(webhookCase((webhook) => { webhook.secret = ["whsec_new", "whsec_old"]; }), []);
  assert.deepEqual(webhookCase((webhook) => { webhook.secret = []; }), ["webhook.secret: must be a string, or a non-empty list of strings"]);
  assert.deepEqual(webhookCase((webhook) => { webhook.secret = ["whsec_new", 7]; }), ["webhook.secret: must be a string, or a non-empty list of strings"]);
  assert.deepEqual(webhookCase((webhook) => { delete webhook.secret; }), ["webhook.secret: must be a string, or a non-empty list of strings"]);
});

test("rejects a value that is not an object", () => {
  assert.deepEqual(validateCase("case"), ["$: must be an object"]);
});

test("requires an id of the form NNNN-name and a name", () => {
  assert.deepEqual(
    caseIssues((value) => {
      value.id = "get";
      value.name = "";
    }),
    ["id: must look like 0001-short-name", "name: must be a non-empty string"],
  );
});

test("requires a known level and at least one requirement", () => {
  assert.deepEqual(
    caseIssues((value) => {
      value.level = "NEVER";
      value.requirements = [];
    }),
    ["level: must be one of MUST, SHOULD, MAY", "requirements: must list at least one requirement"],
  );
});

test("requires call.op to be an identifier and call.args an object", () => {
  assert.deepEqual(
    caseIssues((value) => {
      value.call = { op: "get order", args: [] };
    }),
    ["call.args: must be an object", "call.op: must be an identifier"],
  );
});

test("validates the expected request", () => {
  assert.deepEqual(
    caseIssues((value) => {
      value.expectRequest = { method: "FETCH", path: "orders", headers: { a: 1 } };
    }),
    [
      "expectRequest.headers.a: must be a string",
      "expectRequest.method: must be one of GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS",
      "expectRequest.path: must start with /",
    ],
  );
});

test("validates the response status", () => {
  assert.deepEqual(
    caseIssues((value) => {
      value.respond = { status: 99 };
    }),
    ["respond.status: must be an integer from 100 to 599"],
  );
  assert.deepEqual(
    caseIssues((value) => {
      value.respond = [{ status: 200, text: "data: x\n\n" }, { status: 200, text: 1 }, { status: 200, text: "", json: {} }];
    }),
    ["respond[1].text: must be a string", "respond[2]: has either json or text, not both"],
  );
});

test("an answer may be delayed, chunked or truncated, with checked values", () => {
  assert.deepEqual(
    caseIssues((value) => {
      value.respond = [{ status: 200, delayMs: 300 }, { status: 200, chunked: true }, { status: 200, truncate: true }];
    }),
    [],
  );
  assert.deepEqual(
    caseIssues((value) => {
      value.respond = [{ status: 200, delayMs: -1 }, { status: 200, chunked: "yes" }, { status: 200, chunked: true, truncate: true }];
    }),
    ["respond[0].delayMs: must be a whole number of milliseconds, 0 or more", "respond[1].chunked: must be a boolean", "respond[2]: is either chunked or truncated, not both"],
  );
});

const NEEDS_A_LAYER = "expect: must have an error, or a result in wire and/or decoded (equals is the older name of wire), not both";

test("requires an error or a result layer in expect, not both", () => {
  assert.deepEqual(caseIssues((value) => (value.expect = {})), [NEEDS_A_LAYER]);
  for (const layer of ["equals", "wire", "decoded"]) {
    assert.deepEqual(caseIssues((value) => (value.expect = { [layer]: 1, error: "X" })), [NEEDS_A_LAYER], layer);
  }
  assert.deepEqual(caseIssues((value) => (value.expect = { error: "" })), ["expect.error: must be a non-empty string"]);
});

test("expect may assert the wire result, the decoded result, or both", () => {
  for (const expect of [{ equals: { id: "a b" } }, { wire: { id: "a b" } }, { decoded: { id: "a b" } }, { wire: { full_name: "Ada" }, decoded: { fullName: "Ada" } }, { equals: { id: 1 }, decoded: { id: 1 } }]) {
    assert.deepEqual(caseIssues((value) => (value.expect = expect)), [], JSON.stringify(expect));
  }
});

test("a result layer may be null: an operation without a result", () => {
  for (const layer of ["equals", "wire", "decoded"]) {
    assert.deepEqual(caseIssues((value) => (value.expect = { [layer]: null })), [], layer);
  }
});

test("equals and wire are the same layer and cannot both be given", () => {
  assert.deepEqual(caseIssues((value) => (value.expect = { equals: 1, wire: 1 })), ["expect: has both equals and wire, which are the same layer: use wire"]);
});

test("validateIndex accepts an index that lists every case once", () => {
  assert.deepEqual(validateIndex({ suite: "0.1.0", cases: ["0001-a", "0002-b"] }, new Set(["0001-a", "0002-b"])), []);
});

test("validateIndex reports bad suite versions, duplicates, unknown and unlisted cases", () => {
  const issues = validateIndex({ suite: "v1", cases: ["0001-a", "0001-a", "0009-x"] }, new Set(["0001-a", "0002-b"]));

  assert.deepEqual(issues, [
    "cases: case 0002-b is not listed",
    "cases[1]: duplicate case 0001-a",
    "cases[2]: no case file for 0009-x",
    "suite: must be a version like 1.2.3",
  ]);
});

test("validateNotApplicable requires known cases and a reason", () => {
  const issues = validateNotApplicable({ python: { "0001-a": "no streams in 2.7", "0009-x": "?" }, java: { "0001-a": "" } }, new Set(["0001-a"]));

  assert.deepEqual(issues, ["java.0001-a: needs a reason", "python.0009-x: unknown case"]);
  assert.deepEqual(validateNotApplicable([], new Set()), ["$: must be an object"]);
});

test("renderMatrix shows each case per language with a summary", () => {
  const output = renderMatrix({
    cases: [
      { id: "0001-get-path-param", name: "a" },
      { id: "0002-query", name: "b" },
    ],
    languages: ["ts", "python"],
    results: new Map([
      ["ts:0001-get-path-param", "pass"],
      ["python:0001-get-path-param", "fail"],
      ["ts:0002-query", "n/a"],
    ]),
  });

  assert.equal(
    output,
    [
      `${" ".repeat(21)}ts   python`,
      "0001-get-path-param  ✓    ✗",
      "0002-query           n/a  –",
      "2 cases · 1 passed · 1 failed · 1 n/a · 1 not run",
      "",
    ].join("\n"),
  );
});

test("renderMatrix handles an empty suite", () => {
  assert.equal(renderMatrix({ cases: [], languages: ["ts"], results: new Map() }), "0 cases\n");
});

test("validateNotApplicable reports a language the suite does not cover", () => {
  const issues = validateNotApplicable({ pyton: { "0001-a": "typo" } }, new Set(["0001-a"]), new Set(["python", "go"]));

  assert.deepEqual(issues, ["pyton: unknown language (expected one of python, go)"]);
});
