// @requirement SDKL-HTTP-007
import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeForm, FORM_TYPE } from "../src/form.ts";
import { ArgumentError } from "../src/http.ts";

const text = (value: unknown): string => new TextDecoder().decode(encodeForm(value).content);

test("sorts fields by name, repeats a list's name and leaves out absent and null fields", () => {
  const body = encodeForm({ scope: ["read", "write"], grant_type: "client_credentials", note: undefined, gone: null, client_id: "app 1" });

  assert.equal(body.type, FORM_TYPE);
  assert.equal(new TextDecoder().decode(body.content), "client_id=app+1&grant_type=client_credentials&scope=read&scope=write");
});

test("percent-encodes like a query string and writes numbers, bigints and bools as text", () => {
  assert.equal(text({ a: "a&b=c~d ü", n: 3600, big: 9223372036854775807n, on: true, off: false }), "a=a%26b%3Dc%7Ed+%C3%BC&big=9223372036854775807&n=3600&off=false&on=true");
});

test("an empty object is an empty body", () => {
  assert.equal(text({}), "");
});

test("refuses what is not an object, and nested values", () => {
  assert.throws(() => encodeForm("x"), (error: unknown) => error instanceof ArgumentError);
  assert.throws(() => encodeForm([1]), /must be an object/);
  assert.throws(() => encodeForm({ nested: { a: 1 } }), /form field nested must be text/);
  assert.throws(() => encodeForm({ nested: [{ a: 1 }] }), (error: unknown) => error instanceof ArgumentError);
});
