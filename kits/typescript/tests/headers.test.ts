// @requirement SDKL-HTTP-012
import { test } from "node:test";
import assert from "node:assert/strict";
import { readHeaders, type HeaderSpec } from "../src/headers.ts";
import { HttpResponse } from "../src/http.ts";
import { DecodeError } from "../src/models.ts";

function response(headers: readonly (readonly [string, string])[]): HttpResponse {
  return new HttpResponse(200, headers, new Uint8Array());
}

const SPECS: readonly HeaderSpec[] = [
  { name: "etag", wire: "ETag", type: "string" },
  { name: "remaining", wire: "X-RateLimit-Remaining", type: "int", optional: true },
  { name: "limit", wire: "X-RateLimit-Limit", type: "int64", optional: true },
  { name: "ratio", wire: "X-Ratio", type: "number", optional: true },
  { name: "cached", wire: "X-Cached", type: "bool", optional: true },
  { name: "price", wire: "X-Price", type: "decimal", optional: true },
  { name: "mode", wire: "X-Mode", type: "enum", values: ["a", "b"], optional: true },
];

test("reads headers case-insensitively and converts them to their types", () => {
  const headers = readHeaders(
    response([["etag", '"v1"'], ["x-ratelimit-remaining", "41"], ["X-RATELIMIT-LIMIT", "9223372036854775807"], ["x-ratio", "0.5"], ["x-cached", "true"], ["x-price", "10.50"], ["x-mode", "c"]]),
    SPECS,
  );

  assert.deepEqual(headers, { etag: '"v1"', remaining: 41, limit: 9223372036854775807n, ratio: 0.5, cached: true, price: "10.50", mode: "c" });
});

test("leaves out an optional header the response does not carry", () => {
  assert.deepEqual(readHeaders(response([["etag", "x"]]), SPECS), { etag: "x" });
});

test("a missing required header, or one that does not convert, is a DecodeError", () => {
  assert.throws(() => readHeaders(response([]), SPECS), (error: unknown) => error instanceof DecodeError && /header ETag: the response has no such header/.test(error.message));
  const bad = (name: string, value: string): unknown => () => readHeaders(response([["etag", "x"], [name, value]]), SPECS);
  assert.throws(bad("x-ratelimit-remaining", "many") as () => void, (error: unknown) => error instanceof DecodeError);
  assert.throws(bad("x-ratelimit-limit", "1.5") as () => void, (error: unknown) => error instanceof DecodeError);
  assert.throws(bad("x-ratio", "fast") as () => void, (error: unknown) => error instanceof DecodeError);
  assert.throws(bad("x-cached", "yes") as () => void, /expected true or false/);
  assert.throws(bad("x-price", "ten") as () => void, (error: unknown) => error instanceof DecodeError);
});
