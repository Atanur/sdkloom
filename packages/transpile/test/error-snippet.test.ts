// A TranspileError carries the column and a short snippet of the source, with a caret.

import { test } from "node:test";
import assert from "node:assert/strict";
import { sourceSnippet, transpileLogic, transpileMiddleware, TranspileError, withSource } from "../src/index.ts";

function failure(source: string): TranspileError {
  try {
    transpileMiddleware({ name: "m", source, config: [] }, "python");
  } catch (caught: unknown) {
    if (caught instanceof TranspileError) return caught;
    throw caught;
  }
  throw new Error("expected a TranspileError");
}

test("a parse error points at the token: line, column, the source line and a caret", () => {
  const error = failure("async (req, next, ctx) => {\n  var x = 1;\n  return await next(req);\n}");

  assert.equal(error.line, 2);
  assert.equal(error.column, 3);
  assert.equal(error.snippet, "  2:3 |   var x = 1;\n      |   ^");
  assert.match(error.message, /middleware m, line 2: SL-T002 `var` is not supported/);
  assert.ok(error.message.endsWith(error.snippet ?? ""));
});

test("a lexer error points at the offending character", () => {
  const error = failure('async (req, next, ctx) => {\n  const s = "never closed;\n}');

  assert.equal(error.line, 2);
  assert.ok((error.column ?? 0) > 3);
  assert.match(error.snippet ?? "", /const s = "never closed;/);
});

test("a check error knows only its line: the caret goes under the first character of its code", () => {
  const error = failure('async (req, next, ctx) => {\n  let n = 1;\n    n = "x";\n  return await next(req);\n}');

  assert.equal(error.line, 3);
  assert.equal(error.column, 5);
  assert.equal(error.snippet, '  3:5 |     n = "x";\n      |     ^');
});

test("a logic function error is renamed and still carries the snippet", () => {
  try {
    transpileLogic({ name: "feeCents", input: [], returns: { kind: "int" } } as never, '(input) => "text"', "python");
    throw new Error("expected a TranspileError");
  } catch (caught: unknown) {
    assert.ok(caught instanceof TranspileError);
    assert.match(caught.message, /logic function feeCents, line 1/);
    assert.match(caught.snippet ?? "", /1:\d+ \| \(input\) => "text"/);
  }
});

test("a long line is cut around the caret, and a blank or missing line gives no snippet", () => {
  const line = `${"x".repeat(300)}!`;
  const snippet = sourceSnippet(line, 1, 301) ?? "";
  assert.ok(snippet.split("\n").every((part) => part.length < 140));
  assert.match(snippet, /\^$/);
  assert.equal(sourceSnippet("a\n\nb", 2, 1), undefined);
  assert.equal(sourceSnippet("a", 4, 1), undefined);
  const bare = new TranspileError("m", 9, "oops");
  assert.equal(withSource(bare, "one line"), bare);
  assert.equal(bare.snippet, undefined);
});

test("annotating twice adds the snippet once", () => {
  const error = new TranspileError("m", 1, "oops");
  withSource(error, "  const a = 1;");
  const message = error.message;
  withSource(error, "  const a = 1;");
  assert.equal(error.message, message);
  assert.equal(error.column, 3);
});
