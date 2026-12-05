// @requirement SDKL-HTTP-005
import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeMultipart, MultipartForm } from "../src/multipart.ts";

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
