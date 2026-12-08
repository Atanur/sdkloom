import { test } from "node:test";
import assert from "node:assert/strict";
import { isJsonMediaType, isMediaType, textResult } from "../src/media.ts";
import { validateIr } from "../src/validate-ir.ts";
import { validIr, type Loose } from "./fixtures.ts";

const STRING = { kind: "primitive", name: "string" };
const FORM_MODEL = {
  name: "TokenRequest",
  type: {
    kind: "object",
    fields: [
      { name: "grantType", wire: "grant_type", type: STRING, optional: false, nullable: false },
      { name: "scope", type: { kind: "list", item: STRING }, optional: true, nullable: false },
    ],
  },
};

function operation(extra: Loose): Loose {
  return { name: "probe", method: "POST", path: "/probe", params: [], errors: [], stability: "stable", use: [], ...extra };
}

function issuesWith(extra: Loose, ...types: Loose[]): string[] {
  const ir = validIr();
  ir["types"].push(...types);
  ir["operations"].push(operation(extra));
  return validateIr(ir).filter((issue) => issue.startsWith(`operations[${ir["operations"].length - 1}]`));
}

test("media types: JSON ones include the +json suffix and parameters", () => {
  assert.equal(isJsonMediaType("application/json"), true);
  assert.equal(isJsonMediaType("application/merge-patch+json"), true);
  assert.equal(isJsonMediaType("Application/Vnd.Api+JSON; charset=utf-8"), true);
  assert.equal(isJsonMediaType("text/csv"), false);
  assert.equal(isMediaType("text/csv; charset=utf-8"), true);
  assert.equal(isMediaType("text csv"), false);
  assert.equal(isMediaType(42), false);
});

test("textResult is a string result with a media type that is not JSON", () => {
  assert.equal(textResult({ accept: "text/csv", returns: STRING as never }), true);
  assert.equal(textResult({ accept: "application/vnd.api+json", returns: STRING as never }), false);
  assert.equal(textResult({ returns: STRING as never }), false);
  assert.equal(textResult({ accept: "text/csv", returns: { kind: "primitive", name: "bytes" } }), false);
});

test("HEAD and OPTIONS are methods; HEAD has no body and no result", () => {
  assert.deepEqual(issuesWith({ method: "OPTIONS", returns: STRING }), []);
  assert.deepEqual(issuesWith({ method: "HEAD", responseHeaders: [{ name: "etag", type: STRING, optional: false }] }), []);
  assert.deepEqual(issuesWith({ method: "HEAD", returns: STRING, body: STRING }), [
    "operations[2].body: a HEAD request has no body and its response has none",
    "operations[2].returns: a HEAD request has no body and its response has none",
  ]);
});

test("a form body is a model of scalars and lists of scalars", () => {
  const body = { kind: "ref", name: "TokenRequest" };
  assert.deepEqual(issuesWith({ body, form: true }, FORM_MODEL), []);
  assert.deepEqual(issuesWith({ body: STRING, form: true }), ["operations[2].form: needs a body that is a model"]);
  assert.deepEqual(issuesWith({ body, form: true, contentType: "text/plain" }, FORM_MODEL), ["operations[2].contentType: a form body is always application/x-www-form-urlencoded"]);
  assert.deepEqual(issuesWith({ body, form: false }, FORM_MODEL), ["operations[2].form: must be true"]);
  const nested = { name: "Nested", type: { kind: "object", fields: [{ name: "inner", type: { kind: "map", value: STRING }, optional: false, nullable: false }] } };
  assert.deepEqual(issuesWith({ body: { kind: "ref", name: "Nested" }, form: true }, nested), ["operations[2].form: field inner cannot be form-encoded: only scalars, enums and lists of them"]);
});

test("contentType needs a body of a kind that takes one and a media type", () => {
  assert.deepEqual(issuesWith({ body: { kind: "ref", name: "Order" }, contentType: "application/merge-patch+json" }), []);
  assert.deepEqual(issuesWith({ body: { kind: "primitive", name: "bytes" }, contentType: "image/png" }), []);
  assert.deepEqual(issuesWith({ contentType: "application/json" }), ["operations[2].contentType: needs a body"]);
  assert.deepEqual(issuesWith({ body: { kind: "ref", name: "Order" }, contentType: "nope" }), ["operations[2].contentType: must be a media type such as application/merge-patch+json"]);
  assert.deepEqual(issuesWith({ body: { kind: "primitive", name: "multipart" }, contentType: "multipart/mixed" }), ["operations[2].contentType: a multipart body sets its own Content-Type, with its boundary"]);
});

test("accept: a JSON type, or a non-JSON type with a string, bytes or stream result", () => {
  assert.deepEqual(issuesWith({ accept: "text/csv", returns: STRING }), []);
  assert.deepEqual(issuesWith({ accept: "application/vnd.api+json", returns: { kind: "ref", name: "Order" } }), []);
  assert.deepEqual(issuesWith({ accept: "image/png", returns: { kind: "primitive", name: "bytes" } }), []);
  assert.deepEqual(issuesWith({ accept: "text/csv", returns: { kind: "ref", name: "Order" } }), ["operations[2].accept: text/csv is not JSON: the result must be a string, bytes or a stream"]);
  assert.deepEqual(issuesWith({ accept: "text/csv" }), ["operations[2].accept: needs a result (returns)"]);
  assert.deepEqual(issuesWith({ accept: "text csv", returns: STRING }), ["operations[2].accept: must be a media type such as text/csv"]);
  assert.deepEqual(issuesWith({ accept: "text/plain", events: STRING }), ["operations[2].accept: an event stream is always text/event-stream", "operations[2].accept: needs a result (returns)"]);
});

test("returnsOptional needs a result and cannot be paginated or awaited", () => {
  assert.deepEqual(issuesWith({ returns: { kind: "ref", name: "Order" }, returnsOptional: true }), []);
  assert.deepEqual(issuesWith({ returnsOptional: true }), ["operations[2].returnsOptional: needs a result (returns)"]);
  assert.deepEqual(issuesWith({ returns: STRING, returnsOptional: false }), ["operations[2].returnsOptional: must be true"]);
  assert.ok(issuesWith({ returns: { kind: "ref", name: "Order" }, returnsOptional: true, wait: {} }).some((issue) => issue.includes("cannot be used with wait")));
});

test("responseHeaders are unique scalar headers", () => {
  const header = (name: string, extra: Loose = {}): Loose => ({ name, type: STRING, optional: true, ...extra });
  assert.deepEqual(issuesWith({ responseHeaders: [header("etag"), header("remaining", { wire: "X-RateLimit-Remaining", type: { kind: "primitive", name: "int" } })] }), []);
  assert.deepEqual(issuesWith({ responseHeaders: [header("etag"), header("etag2", { wire: "ETag" })] }), ["operations[2].responseHeaders[1].wire: header ETag is listed twice"]);
  assert.deepEqual(issuesWith({ responseHeaders: [header("etag"), header("etag")] }), ["operations[2].responseHeaders[1].name: duplicate response header etag", "operations[2].responseHeaders[1].wire: header etag is listed twice"]);
  assert.deepEqual(issuesWith({ responseHeaders: [header("bad name")] }), ["operations[2].responseHeaders[0].name: must be an identifier", "operations[2].responseHeaders[0].wire: must be a header name"]);
  assert.deepEqual(issuesWith({ responseHeaders: [header("tags", { type: { kind: "list", item: STRING } })] }), ["operations[2].responseHeaders[0].type: a response header is a string, int, int64, number, bool, decimal, datetime or an enum"]);
  assert.deepEqual(issuesWith({ responseHeaders: "x" }), ["operations[2].responseHeaders: must be a list"]);
  assert.deepEqual(issuesWith({ responseHeaders: [1] }), ["operations[2].responseHeaders[0]: must be an object"]);
});

test("typed multipart parts are named once and need a multipart body", () => {
  const body = { kind: "primitive", name: "multipart" };
  const parts = [
    { name: "note", file: false, optional: true },
    { name: "upload", file: true, optional: false, contentType: "text/csv" },
  ];
  assert.deepEqual(issuesWith({ body, multipart: parts }), []);
  assert.deepEqual(issuesWith({ multipart: parts }), ["operations[2].multipart: needs a multipart body"]);
  assert.deepEqual(issuesWith({ body, multipart: [parts[0], parts[0]] }), ["operations[2].multipart[1].name: duplicate multipart part note"]);
  assert.deepEqual(issuesWith({ body, multipart: [{ name: "", file: false, optional: false }, { name: "n", file: false, optional: false, contentType: "text/csv" }, { name: "m", file: true, optional: false, contentType: "bad" }, 3] }), [
    "operations[2].multipart[0].name: must be a non-empty string",
    "operations[2].multipart[1].contentType: only a file part has a content type",
    "operations[2].multipart[2].contentType: must be a media type such as text/csv",
    "operations[2].multipart[3]: must be an object",
  ]);
  assert.deepEqual(issuesWith({ body, multipart: "x" }), ["operations[2].multipart: must be a list"]);
});
