import { test } from "node:test";
import assert from "node:assert/strict";
import { createCodeWriter } from "../src/code-writer.ts";

test("writes lines with LF endings and one trailing newline", () => {
  const writer = createCodeWriter();
  writer.line("a = 1").line("b = 2");

  assert.equal(writer.toString(), "a = 1\nb = 2\n");
});

test("indents nested blocks", () => {
  const writer = createCodeWriter({ indent: "    " });
  writer.line("def f():").indent((body) => {
    body.line("if x:").indent((inner) => inner.line("return 1"));
    body.line("return 2");
  });

  assert.equal(writer.toString(), "def f():\n    if x:\n        return 1\n    return 2\n");
});

test("uses two spaces by default", () => {
  const writer = createCodeWriter();
  writer.line("{").indent((body) => body.line("x")).line("}");

  assert.equal(writer.toString(), "{\n  x\n}\n");
});

test("collapses repeated blank lines and drops leading and trailing ones", () => {
  const writer = createCodeWriter();
  writer.line().line("a").line().line().line("b").line();

  assert.equal(writer.toString(), "a\n\nb\n");
});

test("does not indent blank lines", () => {
  const writer = createCodeWriter();
  writer.indent((body) => body.line("a").line().line("b"));

  assert.equal(writer.toString(), "  a\n\n  b\n");
});

test("strips trailing whitespace", () => {
  const writer = createCodeWriter();
  writer.line("a   ");

  assert.equal(writer.toString(), "a\n");
});

test("rejects text that contains line breaks", () => {
  const writer = createCodeWriter();

  assert.throws(() => writer.line("a\nb"), /line breaks/);
  assert.throws(() => writer.line("a\r"), /line breaks/);
});

test("an empty writer renders an empty string", () => {
  assert.equal(createCodeWriter().toString(), "");
});
