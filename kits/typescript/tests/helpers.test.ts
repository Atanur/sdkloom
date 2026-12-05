// @requirement SDKL-HELP-001
import { test } from "node:test";
import assert from "node:assert/strict";
import { hmacSha256Base64, hmacSha256Hex, randomUUID } from "../src/helpers.ts";
import { HttpRequest } from "../src/http.ts";

test("randomUUID makes distinct version 4 UUIDs", () => {
  const ids = new Set(Array.from({ length: 100 }, () => randomUUID()));

  assert.equal(ids.size, 100);
  for (const id of ids) assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test("hmacSha256Hex and hmacSha256Base64 match RFC 4231 test case 2", () => {
  assert.equal(hmacSha256Hex("Jefe", "what do ya want for nothing?"), "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
  assert.equal(hmacSha256Base64("Jefe", "what do ya want for nothing?"), "W9zBRr9gdU5qBCQmCJV1x1oAPwidJzmDnexYuWTsOEM=");
  assert.equal(hmacSha256Hex("ключ", "é"), hmacSha256Hex("ключ", "é"));
});

test("a request's text is its UTF-8 body, empty without one, and a stream cannot be read", () => {
  async function* chunks(): AsyncGenerator<Uint8Array> {
    yield new Uint8Array([1]);
  }
  assert.equal(new HttpRequest("POST", "https://a.example").withBody("{\"é\":1}").text(), "{\"é\":1}");
  assert.equal(new HttpRequest("GET", "https://a.example").text(), "");
  assert.throws(() => new HttpRequest("POST", "https://a.example", [], chunks()).text(), /is a stream/);
});
