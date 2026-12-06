// @requirement SDKL-JSON-001
// @requirement SDKL-JSON-002
// @requirement SDKL-JSON-003
// @requirement SDKL-JSON-004
import { test } from "node:test";
import assert from "node:assert/strict";
import { asArray, asBoolean, asDecimal, asEnum, asInteger, asMap, asNumber, asObject, asString, encodeArray, jsonKind, oneOfMismatch, encodeJson, encodeMap, field } from "../src/models.ts";

test("asObject keeps fields it does not know", () => {
  assert.deepEqual(asObject({ a: 1, extra: "x" }, "$"), { a: 1, extra: "x" });
});

test("asEnum keeps values it does not know", () => {
  assert.equal(asEnum("EUR", "$.currency", ["TRY", "USD"]), "EUR");
});

test("asEnum still requires a string", () => {
  assert.throws(() => asEnum(1, "$.currency", ["TRY", "USD"]), /\$\.currency: expected one of TRY, USD, got number 1/);
});

test("primitive decoders report the path, the expected type and the actual value", () => {
  assert.throws(() => asString(1, "$.id"), /\$\.id: expected a string, got number 1/);
  assert.throws(() => asInteger(1.5, "$.n"), /\$\.n: expected an integer, got number 1\.5/);
  assert.throws(() => asNumber("1", "$.n"), /\$\.n: expected a number, got string "1"/);
  assert.throws(() => asBoolean(null, "$.b"), /\$\.b: expected a boolean, got null/);
  assert.throws(() => asObject([], "$"), /\$: expected an object, got array/);
  assert.equal(asNumber(1.5, "$"), 1.5);
  assert.equal(asBoolean(false, "$"), false);
});

test("an integer beyond the safe range is refused instead of rounded", () => {
  assert.equal(asInteger(Number.MAX_SAFE_INTEGER, "$.n"), Number.MAX_SAFE_INTEGER);
  assert.throws(() => asInteger(Number.MAX_SAFE_INTEGER + 1, "$.n"), /\$\.n: is outside the safe integer range/);
});

test("asDecimal accepts strings and JSON numbers", () => {
  assert.equal(asDecimal("10.50", "$"), "10.50");
  assert.equal(asDecimal(10.5, "$"), "10.5");
  assert.throws(() => asDecimal("1e3x", "$.amount"), /\$\.amount: expected a decimal, got string "1e3x"/);
});

test("asArray and asMap decode every item with its path", () => {
  assert.deepEqual(asArray([1, 2], "$.l", asInteger), [1, 2]);
  assert.throws(() => asArray([1, "x"], "$.l", asInteger), /\$\.l\[1\]: expected an integer/);
  assert.deepEqual(asMap({ a: 1 }, "$.m", asInteger), { a: 1 });
  assert.throws(() => asMap({ a: "x" }, "$.m", asInteger), /\$\.m\.a: expected an integer/);
});

test("field enforces optional and nullable separately", () => {
  const object = asObject({ a: null }, "$");

  assert.equal(field(object, "a", "$", asString, { optional: false, nullable: true }), null);
  // Many servers send null for a field they leave out: for an optional field that cannot be null it reads as absent.
  assert.equal(field(object, "a", "$", asString, { optional: true, nullable: false }), undefined);
  assert.throws(() => field(object, "a", "$", asString, { optional: false, nullable: false }), /\$\.a: expected a string, got null/);
  assert.equal(field(object, "b", "$", asString, { optional: true, nullable: false }), undefined);
  assert.throws(() => field(object, "b", "$", asString, { optional: false, nullable: true }), /\$\.b: is required/);
});

test("encodeJson sends unknown union variants back exactly as they were received", () => {
  const raw = { type: "wallet", provider: "acme", nested: { a: [1, null] } };
  const value = { id: "p1", method: { type: "$unknown", unknownTag: "wallet", raw }, methods: [{ type: "$unknown", unknownTag: "wallet", raw }] };

  assert.deepEqual(JSON.parse(new TextDecoder().decode(encodeJson(value))), { id: "p1", method: raw, methods: [raw] });
});

test("encodeJson finds unknown union variants whatever the discriminator is called", () => {
  const raw = { kind: "wallet", provider: "acme" };
  const value = { method: { kind: "$unknown", unknownTag: "wallet", raw } };

  assert.deepEqual(JSON.parse(new TextDecoder().decode(encodeJson(value))), { method: raw });
});

test("encodeJson drops undefined fields and returns UTF-8 bytes", () => {
  assert.equal(new TextDecoder().decode(encodeJson({ a: 1, b: undefined, c: "ş" })), '{"a":1,"c":"ş"}');
});

test("encodeArray and encodeMap encode every item and keep the map's keys", () => {
  const shout = (text: string): string => text.toUpperCase();

  assert.deepEqual(encodeArray(["a", "b"], shout), ["A", "B"]);
  assert.deepEqual(encodeMap({ "reply_to": "x" }, shout), { "reply_to": "X" });
});

test("jsonKind names what JSON calls a value and oneOfMismatch lists the kinds a oneOf accepts", () => {
  assert.deepEqual([null, [], {}, "a", 1, true, Number.NaN].map(jsonKind), ["null", "array", "object", "string", "number", "boolean", "other"]);
  assert.match(oneOfMismatch("$.to", ["string", "array"], 5).message, /^\$\.to: expected a value of one of these JSON kinds: string, array, got number 5$/);
});
