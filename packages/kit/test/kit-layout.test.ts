import { test } from "node:test";
import assert from "node:assert/strict";
import { checkKitLayout } from "../src/kit-layout.ts";

const BLOCK = "# @block a.b\n# @end\n";
const complete = [
  { path: "kit.json", text: "{}" },
  { path: "versions.json", text: "{}" },
  { path: "src/http.py", text: BLOCK },
  { path: "tests/test_http.py", text: "" },
];

test("a complete kit has no layout issues", () => {
  assert.deepEqual(checkKitLayout({ name: "zig", files: complete, template: false }), []);
});

test("missing manifest, versions, sources and tests are reported in that order", () => {
  assert.deepEqual(checkKitLayout({ files: [], template: false }).map((issue) => issue.code), ["LAYOUT001", "LAYOUT002", "LAYOUT003", "LAYOUT004"]);
});

test("a runtime file without a block is reported by path", () => {
  const issues = checkKitLayout({ name: "zig", files: [...complete, { path: "src/plain.py", text: "x = 1\n" }], template: false });
  assert.deepEqual(issues, [{ code: "LAYOUT005", file: "src/plain.py", message: "has no @block; runtime code must sit in cited blocks" }]);
});

test("template leftovers fail a contributed kit but not the template itself", () => {
  const files = [...complete, { path: "src/example.py", text: `${BLOCK}# @source [1] https://docs.example.org/paths\n` }];
  const contributed = checkKitLayout({ name: "template", files, template: false });
  assert.deepEqual(contributed.map((issue) => issue.code), ["LAYOUT006", "LAYOUT007"]);
  assert.match(contributed[0]?.message ?? "", /docs\.example\.org/);
  assert.deepEqual(checkKitLayout({ name: "template", files, template: true }), []);
});
