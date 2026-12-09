import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBlocks } from "../src/block-parser.ts";

const PYTHON_OPTIONS = { commentPrefix: "#", file: "sdkloom_runtime/http.py" } as const;

const SEND_BLOCK = [
  "# @block       http.send",
  "# @summary     Sends a request with the standard library.",
  "# @versions    >=3.4.3",
  "# @strategy    urllib-request",
  "# @source      [1] https://docs.example.org/http",
  '# @quote       [1] "Open the URL."',
  "# @retrieved   2026-12-05",
  "# @tests       tests/test_http.py::SendTests",
  "# @requirement SDKL-HTTP-001",
  "def send(request, timeout):",
  "    return None",
  "# @end",
];

test("parses a block with its metadata and code", () => {
  const result = parseBlocks(["import sys", "", ...SEND_BLOCK].join("\n"), PYTHON_OPTIONS);

  assert.deepEqual(result.errors, []);
  assert.equal(result.blocks.length, 1);
  const block = result.blocks[0];
  assert.ok(block);
  assert.equal(block.id, "http.send");
  assert.equal(block.file, "sdkloom_runtime/http.py");
  assert.equal(block.line, 3);
  assert.equal(block.summary, "Sends a request with the standard library.");
  assert.equal(block.versions, ">=3.4.3");
  assert.equal(block.strategy, "urllib-request");
  assert.deepEqual(block.sources, [{ index: 1, url: "https://docs.example.org/http" }]);
  assert.deepEqual(block.quotes, [{ index: 1, text: "Open the URL." }]);
  assert.equal(block.retrieved, "2026-12-05");
  assert.deepEqual(block.tests, ["tests/test_http.py::SendTests"]);
  assert.deepEqual(block.requirements, ["SDKL-HTTP-001"]);
  assert.equal(block.code, "def send(request, timeout):\n    return None");
});

test("keeps several blocks with the same id", () => {
  const text = [...SEND_BLOCK, "", ...SEND_BLOCK.map((line) => line.replace(">=3.4.3", ">=2.7.9 <3"))].join("\n");
  const result = parseBlocks(text, PYTHON_OPTIONS);

  assert.deepEqual(result.errors, []);
  assert.deepEqual(
    result.blocks.map((block) => block.versions),
    [">=3.4.3", ">=2.7.9 <3"],
  );
});

test("accumulates repeated multi-value tags", () => {
  const text = [
    "# @block a.b",
    "# @source [1] https://docs.example.org/one",
    "# @source [2] https://docs.example.org/two",
    '# @quote [1] "first"',
    '# @quote [2] "second"',
    "# @tests t1",
    "# @tests t2",
    "# @requirement R-1",
    "# @requirement R-2",
    "x = 1",
    "# @end",
  ].join("\n");
  const block = parseBlocks(text, PYTHON_OPTIONS).blocks[0];

  assert.ok(block);
  assert.equal(block.sources.length, 2);
  assert.equal(block.quotes.length, 2);
  assert.deepEqual(block.tests, ["t1", "t2"]);
  assert.deepEqual(block.requirements, ["R-1", "R-2"]);
});

test("supports the // comment prefix", () => {
  const text = ["// @block http.send", "// @summary Sends.", "export const send = () => null;", "// @end"].join("\n");
  const result = parseBlocks(text, { commentPrefix: "//", file: "http.ts" });

  assert.deepEqual(result.errors, []);
  assert.equal(result.blocks[0]?.code, "export const send = () => null;");
});

test("reads optional tags", () => {
  const text = [
    "# @block a.b",
    "# @security Enforces certificate verification.",
    "# @since-kit 0.1.0",
    "# @deprecated Use a.c instead.",
    "x = 1",
    "# @end",
  ].join("\n");
  const block = parseBlocks(text, PYTHON_OPTIONS).blocks[0];

  assert.equal(block?.security, "Enforces certificate verification.");
  assert.equal(block?.sinceKit, "0.1.0");
  assert.equal(block?.deprecated, "Use a.c instead.");
});

test("reports a block that is never closed", () => {
  const result = parseBlocks(["# @block a.b", "x = 1"].join("\n"), PYTHON_OPTIONS);

  assert.equal(result.errors.length, 1);
  assert.equal(result.errors[0]?.line, 1);
  assert.match(result.errors[0]?.message ?? "", /not closed/);
});

test("reports @end without an open block", () => {
  const result = parseBlocks(["x = 1", "# @end"].join("\n"), PYTHON_OPTIONS);

  assert.equal(result.errors[0]?.line, 2);
  assert.match(result.errors[0]?.message ?? "", /without an open block/);
});

test("reports a nested block", () => {
  const result = parseBlocks(["# @block a.b", "x = 1", "# @block a.c", "# @end"].join("\n"), PYTHON_OPTIONS);

  assert.equal(result.errors[0]?.line, 3);
  assert.match(result.errors[0]?.message ?? "", /nested/);
});

test("reports an unknown tag", () => {
  const result = parseBlocks(["# @block a.b", "# @foo bar", "x = 1", "# @end"].join("\n"), PYTHON_OPTIONS);

  assert.equal(result.errors[0]?.line, 2);
  assert.match(result.errors[0]?.message ?? "", /unknown tag @foo/);
});

test("reports a repeated single-value tag", () => {
  const text = ["# @block a.b", "# @summary one", "# @summary two", "x = 1", "# @end"].join("\n");
  const result = parseBlocks(text, PYTHON_OPTIONS);

  assert.equal(result.errors[0]?.line, 3);
  assert.match(result.errors[0]?.message ?? "", /@summary appears more than once/);
});

test("reports malformed @source and @quote values", () => {
  const text = [
    "# @block a.b",
    "# @source https://docs.example.org/no-index",
    "# @quote [1] not quoted",
    "x = 1",
    "# @end",
  ].join("\n");
  const result = parseBlocks(text, PYTHON_OPTIONS);

  assert.deepEqual(
    result.errors.map((error) => error.line),
    [2, 3],
  );
  assert.match(result.errors[0]?.message ?? "", /@source must look like/);
  assert.match(result.errors[1]?.message ?? "", /@quote must look like/);
});

test("reports a block without code", () => {
  const result = parseBlocks(["# @block a.b", "# @summary Nothing.", "# @end"].join("\n"), PYTHON_OPTIONS);

  assert.match(result.errors[0]?.message ?? "", /has no code/);
});

test("reports a tag with an empty value", () => {
  const result = parseBlocks(["# @block a.b", "# @summary", "x = 1", "# @end"].join("\n"), PYTHON_OPTIONS);

  assert.match(result.errors[0]?.message ?? "", /@summary needs a value/);
});

test("parses CRLF line endings the same as LF", () => {
  const lf = parseBlocks(SEND_BLOCK.join("\n"), PYTHON_OPTIONS);
  const crlf = parseBlocks(SEND_BLOCK.join("\r\n"), PYTHON_OPTIONS);

  assert.deepEqual(crlf.errors, []);
  assert.deepEqual(crlf.blocks, lf.blocks);
});
