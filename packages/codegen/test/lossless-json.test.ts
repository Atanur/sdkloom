import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalJson, parseLossless, stringifyLossless } from "../src/index.ts";

test("parseLossless reads an integer beyond 2^53 as a bigint and everything else as JSON.parse does", () => {
  assert.deepEqual(parseLossless('{"a":9007199254740993,"b":9223372036854775807,"c":-9223372036854775808,"d":9007199254740991,"e":1.5,"f":1e30,"g":"9007199254740993","h":[true,null,18446744073709551616]}'), {
    a: 9007199254740993n,
    b: 9223372036854775807n,
    c: -9223372036854775808n,
    d: 9007199254740991,
    e: 1.5,
    f: 1e30,
    g: "9007199254740993",
    h: [true, null, 18446744073709551616n],
  });
});

test("stringifyLossless writes a bigint as a JSON number with every digit and keeps indentation", () => {
  assert.equal(stringifyLossless({ a: 9223372036854775807n, b: [1n, "x"] }), '{"a":9223372036854775807,"b":[1,"x"]}');
  assert.equal(stringifyLossless({ a: 9007199254740993n }, 2), '{\n  "a": 9007199254740993\n}');
});

test("a value survives a parse and a stringify with every digit", () => {
  const text = '{"id":9007199254740993,"max":9223372036854775807}';

  assert.equal(stringifyLossless(parseLossless(text)), text);
});

test("canonicalJson sorts keys, writes a bigint's digits and treats a small bigint like the same number", () => {
  assert.equal(canonicalJson({ b: 9223372036854775807n, a: 1 }), '{\n  "a": 1,\n  "b": 9223372036854775807\n}\n');
  assert.equal(canonicalJson({ n: 5n }), canonicalJson({ n: 5 }));
});
