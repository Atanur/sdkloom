// @requirement SDKL-HTTP-005
// @requirement SDKL-HTTP-013
import { test } from "node:test";
import assert from "node:assert/strict";
import { ArgumentError } from "../src/http.ts";
import { checkParts, encodeMultipart, MultipartForm, type PartSpec } from "../src/multipart.ts";

test("encodes fields and files in order with their dispositions, a content type for files and the closing boundary", () => {
  const form = new MultipartForm().field("title", "Q4 ü").file("report", "q4 \"final\".csv", "text/csv", new TextEncoder().encode("a,b\r\n1,2"));
  const { content, type } = encodeMultipart(form, "b0undary");

  assert.equal(type, "multipart/form-data; boundary=b0undary");
  assert.equal(
    new TextDecoder().decode(content),
    '--b0undary\r\nContent-Disposition: form-data; name="title"\r\n\r\nQ4 ü\r\n' +
      '--b0undary\r\nContent-Disposition: form-data; name="report"; filename="q4 %22final%22.csv"\r\nContent-Type: text/csv\r\n\r\na,b\r\n1,2\r\n' +
      "--b0undary--\r\n",
  );
});

test("a form is immutable and the default boundary is random", () => {
  const empty = new MultipartForm();
  const one = empty.field("a", "1");
  const first = encodeMultipart(one).type;

  assert.equal(empty.parts.length, 0);
  assert.equal(one.parts.length, 1);
  assert.match(first, /^multipart\/form-data; boundary=sdkloom-[0-9a-f-]{36}$/);
  assert.ok(first !== encodeMultipart(one).type);
});

const PARTS: readonly PartSpec[] = [
  { name: "caption", file: false, optional: true },
  { name: "file", file: true, contentType: "text/csv" },
];

test("a typed form is checked: required parts present, files and fields told apart, unknown parts refused", () => {
  const bytes = new Uint8Array();

  assert.doesNotThrow(() => checkParts(new MultipartForm().file("file", "a.csv", "text/csv", bytes), PARTS));
  assert.throws(() => checkParts(new MultipartForm().field("caption", "x"), PARTS), /part file is required/);
  assert.throws(() => checkParts(new MultipartForm().file("file", "a.csv", "text/csv", bytes).field("extra", "x"), PARTS), /part extra is not one of caption, file/);
  assert.throws(() => checkParts(new MultipartForm().field("file", "x"), PARTS), /part file must be a file/);
  assert.throws(() => checkParts(new MultipartForm().file("caption", "c.txt", "text/plain", bytes).file("file", "a.csv", "text/csv", bytes), PARTS), (error: unknown) => error instanceof ArgumentError);
});

test("a file without a content type takes the one its part declares", () => {
  const form = new MultipartForm([{ name: "file", value: new Uint8Array(), filename: "a.csv" }]);

  assert.equal(checkParts(form, PARTS).parts[0]?.contentType, "text/csv");
  assert.equal(checkParts(new MultipartForm().file("file", "a.csv", "text/plain", new Uint8Array()), PARTS).parts[0]?.contentType, "text/plain");
  assert.match(new TextDecoder().decode(encodeMultipart(checkParts(form, PARTS), "b").content), /Content-Type: text\/csv/);
});
