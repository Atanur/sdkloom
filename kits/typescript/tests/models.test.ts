// @requirement SDKL-JSON-001
// @requirement SDKL-JSON-002
// @requirement SDKL-JSON-003
// @requirement SDKL-JSON-004
// @requirement SDKL-JSON-006
import { test } from "node:test";
import assert from "node:assert/strict";
import { asArray, asBoolean, asBytes, asDate, asDateTime, asPresent, asUnknown, asUuid, encodeBytes, hasKeys, UnknownValue, asDecimal, asEnum, asInt64, asInteger, asMap, asNumber, asObject, asString, encodeArray, jsonKind, oneOfMismatch, encodeJson, encodeMap, field } from "../src/models.ts";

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

test("an integer beyond the safe range is refused instead of rounded, and the message names t.int64()", () => {
  assert.equal(asInteger(Number.MAX_SAFE_INTEGER, "$.n"), Number.MAX_SAFE_INTEGER);
  assert.throws(() => asInteger(Number.MAX_SAFE_INTEGER + 1, "$.n"), /\$\.n: is outside the safe integer range/);
  assert.throws(() => asInteger(9007199254740993n, "$.n"), /\$\.n: is outside the safe integer range.*t\.int64\(\)/);
});

test("asInt64 keeps every digit of a bigint and accepts a safe integer number", () => {
  assert.equal(asInt64(9007199254740993n, "$.id"), 9007199254740993n);
  assert.equal(asInt64(9223372036854775807n, "$.id"), 9223372036854775807n);
  assert.equal(asInt64(-9223372036854775808n, "$.id"), -9223372036854775808n);
  assert.equal(asInt64(42, "$.id"), 42n);
});

test("asInt64 refuses a value outside 64 bits and anything that is not a whole number", () => {
  assert.throws(() => asInt64(9223372036854775808n, "$.id"), /\$\.id: is outside the 64-bit integer range: 9223372036854775808/);
  assert.throws(() => asInt64(-9223372036854775809n, "$.id"), /outside the 64-bit integer range/);
  assert.throws(() => asInt64(1.5, "$.id"), /\$\.id: expected a 64-bit integer, got number 1\.5/);
  assert.throws(() => asInt64("1", "$.id"), /\$\.id: expected a 64-bit integer, got string "1"/);
  assert.throws(() => asInt64(Number.MAX_SAFE_INTEGER + 1, "$.id"), /expected a 64-bit integer/);
});

test("a bigint reads as a number where a number or a decimal is expected, and has the JSON kind number", () => {
  assert.equal(asNumber(12345678901234567890n, "$"), 12345678901234567890);
  assert.equal(asDecimal(12345678901234567890n, "$"), "12345678901234567890");
  assert.equal(jsonKind(1n), "number");
});

test("encodeJson writes a bigint as a JSON number with every digit, nested anywhere", () => {
  const value = { id: 9007199254740993n, balance: 9223372036854775807n, floor: -9223372036854775808n, ids: [1n, 9007199254740993n], by: { n: 9007199254740993n }, text: "9007199254740993" };

  assert.equal(
    new TextDecoder().decode(encodeJson(value)),
    '{"id":9007199254740993,"balance":9223372036854775807,"floor":-9223372036854775808,"ids":[1,9007199254740993],"by":{"n":9007199254740993},"text":"9007199254740993"}',
  );
});

test("encodeJson keeps a string that looks like a bigint a string, and a bigint inside an unknown variant a number", () => {
  const raw = { type: "wallet", big: 9007199254740993n };
  const value = { method: { type: "$unknown", unknownTag: "wallet", raw }, label: "sdkloom-int-x:5" };

  assert.equal(new TextDecoder().decode(encodeJson(value)), '{"method":{"type":"wallet","big":9007199254740993},"label":"sdkloom-int-x:5"}');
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

test("asDateTime and asDate accept RFC 3339 values as received and check month, day, leap years, time and offset ranges", () => {
  for (const ok of ["2026-01-01T00:00:00Z", "2026-01-01t00:00:00z", "2016-12-31T23:59:60.123+23:59", "2024-02-29T12:00:00-08:00"]) assert.equal(asDateTime(ok, "$.at"), ok);
  for (const bad of ["2026-01-01", "2026-01-01 00:00:00Z", "2026-13-01T00:00:00Z", "2023-02-29T00:00:00Z", "1900-02-29T00:00:00Z", "2026-04-31T00:00:00Z", "2026-01-01T24:00:00Z", "2026-01-01T00:60:00Z", "2026-01-01T00:00:61Z", "2026-01-01T00:00:00", "2026-01-01T00:00:00+24:00", "2026-01-01T00:00:00+01:60", "2026-01-01T00:00:00.Z"]) {
    assert.throws(() => asDateTime(bad, "$.at"), /\$\.at: expected an RFC 3339 date-time/, bad);
  }
  assert.throws(() => asDateTime(5, "$.at"), /expected an RFC 3339 date-time, got number 5/);
  assert.equal(asDate("2000-02-29", "$.on"), "2000-02-29");
  for (const bad of ["2023-02-29", "2026-00-10", "2026-01-32", "2026-1-1", "2026-01-01T00:00:00Z"]) assert.throws(() => asDate(bad, "$.on"), /\$\.on: expected an RFC 3339 date/, bad);
});

test("asUuid accepts the 8-4-4-4-12 hex form in either case and keeps it as received", () => {
  assert.equal(asUuid("123E4567-e89b-42d3-A456-426614174000", "$.id"), "123E4567-e89b-42d3-A456-426614174000");
  for (const bad of ["123e4567e89b42d3a456426614174000", "123e4567-e89b-42d3-a456-42661417400", "{123e4567-e89b-42d3-a456-426614174000}", "123e4567-e89b-42d3-a456-42661417400g", 1]) {
    assert.throws(() => asUuid(bad, "$.id"), /\$\.id: expected a UUID/);
  }
});

test("asBytes reads standard base64 with or without padding and refuses everything else; encodeBytes always pads", () => {
  assert.deepEqual([...asBytes("", "$")], []);
  assert.deepEqual([...asBytes("AQID", "$")], [1, 2, 3]);
  assert.deepEqual([...asBytes("AQI=", "$")], [1, 2]);
  assert.deepEqual([...asBytes("AQI", "$")], [1, 2]);
  assert.deepEqual([...asBytes("+/8=", "$")], [251, 255]);
  for (const bad of ["-_8=", "AQ I=", "A", "AQI==", "AQ=", "AQ=A", "=AQI", "AQID\n", 5]) assert.throws(() => asBytes(bad, "$.blob"), /\$\.blob: expected base64 bytes/, String(bad));
  assert.equal(encodeBytes(new Uint8Array([1, 2])), "AQI=");
  assert.equal(encodeBytes(new Uint8Array()), "");
  assert.equal(encodeBytes(new Uint8Array(100000).fill(255)).length, 133336);
  assert.equal(new TextDecoder().decode(encodeJson({ blob: new Uint8Array([1, 2, 3]), list: [new Uint8Array([1])] })), '{"blob":"AQID","list":["AQ=="]}');
});

test("asUnknown keeps any value, asPresent refuses null, UnknownValue is written back as the raw value and hasKeys accepts null values", () => {
  assert.equal(asUnknown(null, "$"), null);
  assert.throws(() => asPresent(null, "$.data"), /\$\.data: expected a value other than null, got null/);
  assert.deepEqual(asPresent({ a: null }, "$.data"), { a: null });
  assert.equal(new TextDecoder().decode(encodeJson({ x: new UnknownValue({ future: [1, null] }), y: [new UnknownValue("s")] })), '{"x":{"future":[1,null]},"y":["s"]}');
  assert.equal(hasKeys({ a: null, b: 1 }, ["a", "b"]), true);
  assert.equal(hasKeys({ a: 1 }, ["a", "b"]), false);
});
