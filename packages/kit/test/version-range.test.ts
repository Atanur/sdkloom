import { test } from "node:test";
import assert from "node:assert/strict";
import {
  compareVersions,
  findGaps,
  formatInterval,
  parseRange,
  parseVersion,
  rangesOverlap,
} from "../src/version-range.ts";

test("parseVersion splits numeric segments", () => {
  assert.deepEqual(parseVersion("3.4.3"), [3, 4, 3]);
});

test("parseVersion rejects non-numeric segments", () => {
  assert.throws(() => parseVersion("3.x"), /invalid version/);
  assert.throws(() => parseVersion(""), /invalid version/);
});

test("compareVersions treats missing segments as zero", () => {
  assert.equal(compareVersions([3], [3, 0, 0]), 0);
  assert.equal(compareVersions([2, 7, 9], [3]), -1);
  assert.equal(compareVersions([11], [8]), 1);
});

test("parseRange reads a lower bound only", () => {
  assert.deepEqual(parseRange(">=3.4.3"), { min: [3, 4, 3], max: null });
});

test("parseRange reads a lower and an upper bound", () => {
  assert.deepEqual(parseRange(">=2.7.9 <3"), { min: [2, 7, 9], max: [3] });
});

test("parseRange treats a bare version as that release line", () => {
  assert.deepEqual(parseRange("8"), { min: [8], max: [9] });
  assert.deepEqual(parseRange("2.7"), { min: [2, 7], max: [2, 8] });
});

test("parseRange treats * as every version", () => {
  assert.deepEqual(parseRange("*"), { min: null, max: null });
});

test("parseRange rejects unsupported operators and empty text", () => {
  assert.throws(() => parseRange("<=3"), /unsupported/);
  assert.throws(() => parseRange("~3"), /unsupported/);
  assert.throws(() => parseRange("   "), /empty/);
});

test("parseRange rejects an empty interval", () => {
  assert.throws(() => parseRange(">=3 <3"), /empty interval/);
});

test("parseRange rejects repeated bounds", () => {
  assert.throws(() => parseRange(">=3 >=4"), /more than one lower bound/);
  assert.throws(() => parseRange("<3 <4"), /more than one upper bound/);
});

test("rangesOverlap detects overlapping intervals", () => {
  assert.equal(rangesOverlap(parseRange(">=3"), parseRange(">=2.7 <3.1")), true);
  assert.equal(rangesOverlap(parseRange("*"), parseRange("8")), true);
});

test("rangesOverlap treats touching half-open intervals as disjoint", () => {
  assert.equal(rangesOverlap(parseRange(">=2.7 <3"), parseRange(">=3")), false);
});

test("findGaps returns uncovered intervals within the supported range", () => {
  const gaps = findGaps([parseRange(">=2.7.9 <3"), parseRange(">=3.4.3")], parseRange(">=2.7"));
  assert.deepEqual(gaps.map(formatInterval), [">=2.7 <2.7.9", ">=3 <3.4.3"]);
});

test("findGaps reports an uncovered tail", () => {
  const gaps = findGaps([parseRange(">=2.7 <3")], parseRange(">=2.7"));
  assert.deepEqual(gaps.map(formatInterval), [">=3"]);
});

test("findGaps returns nothing when the range is fully covered", () => {
  const gaps = findGaps([parseRange(">=3"), parseRange(">=2.7 <3")], parseRange(">=2.7"));
  assert.deepEqual(gaps, []);
});

test("formatInterval renders open bounds", () => {
  assert.equal(formatInterval({ min: null, max: null }), "*");
  assert.equal(formatInterval({ min: [3], max: null }), ">=3");
  assert.equal(formatInterval({ min: null, max: [3] }), "<3");
});
