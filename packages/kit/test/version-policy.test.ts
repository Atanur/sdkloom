import { test } from "node:test";
import assert from "node:assert/strict";
import { checkVersionPolicy } from "../src/version-policy.ts";

const VALID = {
  default: { range: ">=11", test: ["11", "21"] },
  variants: { jdk8: { range: "8", test: ["8"] } },
  eol: { "8": "info" },
};

test("accepts a valid policy", () => {
  assert.deepEqual(checkVersionPolicy(VALID), []);
});

test("accepts a policy without variants or eol", () => {
  assert.deepEqual(checkVersionPolicy({ default: { range: ">=3.8", test: ["3.8", "3.14"] } }), []);
});

test("reports a missing or malformed default", () => {
  assert.deepEqual(checkVersionPolicy({}), ["default: must be an object with range and test"]);
  assert.deepEqual(checkVersionPolicy(null), ["policy must be an object"]);
});

test("reports an invalid range", () => {
  assert.deepEqual(checkVersionPolicy({ default: { range: "<=3", test: ["3"] } }), [
    'default.range: unsupported range token "<=3" (use ">=X", "<X", "X" or "*")',
  ]);
});

test("reports a test version outside its range", () => {
  assert.deepEqual(checkVersionPolicy({ default: { range: ">=11", test: ["8"] } }), ["default.test: 8 is outside >=11"]);
});

test("reports a test list that is empty or not strings", () => {
  assert.deepEqual(checkVersionPolicy({ default: { range: ">=11", test: [] } }), ["default.test: must list at least one version"]);
  assert.deepEqual(checkVersionPolicy({ default: { range: ">=11", test: [11] } }), ["default.test: must list at least one version"]);
});

test("reports a variant that overlaps the default or another variant", () => {
  const policy = {
    default: { range: ">=11", test: ["11"] },
    variants: { a: { range: ">=8 <12", test: ["8"] }, b: { range: ">=7 <9", test: ["7"] } },
  };

  assert.deepEqual(checkVersionPolicy(policy), ["variants.a: overlaps default", "variants.b: overlaps variants.a"]);
});

test("reports an unknown eol level", () => {
  assert.deepEqual(checkVersionPolicy({ ...VALID, eol: { "8": "block" } }), ['eol.8: must be "info"']);
});

test("accepts strategies and excluded files, and reports malformed ones", () => {
  const line = { range: ">=11", test: ["11"], strategies: { release: "11" }, exclude: ["Old.java"] };
  assert.deepEqual(checkVersionPolicy({ default: line }), []);

  assert.deepEqual(checkVersionPolicy({ default: { ...line, strategies: { release: 11 }, exclude: "Old.java" } }), [
    "default.strategies: must map names to strings",
    "default.exclude: must list file paths",
  ]);
});

test("notes need text and an https source", () => {
  const note = { text: "End of life since 2024-10-07.", source: "https://devguide.python.org/versions/" };
  assert.deepEqual(checkVersionPolicy({ default: { range: ">=3.8", test: ["3.8"] }, notes: { "3.8": note } }), []);
  assert.deepEqual(checkVersionPolicy({ default: { range: ">=3.8", test: ["3.8"] }, notes: { "3.8": { text: "", source: "http://x" } } }), ["notes.3.8: must have text and an https source"]);
});
