import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCoverage } from "./build-site.ts";

test("parseCoverage reads the operations and the error statuses of the report line", () => {
  assert.deepEqual(parseCoverage("API coverage: 15/16 operations, 5/6 error statuses, 2/4 error bodies"), { operations: [15, 16], errors: [5, 6] });
  assert.deepEqual(parseCoverage("API coverage: 15/16 operations, 5/6 error statuses"), { operations: [15, 16], errors: [5, 6] });
});

test("parseCoverage still reads the older report line, and rejects other lines", () => {
  assert.deepEqual(parseCoverage("API coverage: 15/16 operations, 5/5 declared errors"), { operations: [15, 16], errors: [5, 5] });
  assert.equal(parseCoverage("untested operations: a"), undefined);
});
