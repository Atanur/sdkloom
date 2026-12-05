import { test } from "node:test";
import assert from "node:assert/strict";
import { parseMiddleware, TranspileError } from "../src/index.ts";

const RETRY = `async (req, next, ctx) => {
    const maxRetries = ctx.config.maxRetries ?? 2;
    let response = await next(req);
    for (let attempt = 1; attempt <= maxRetries && (response.status === 429 || response.status >= 500); attempt += 1) {
      await ctx.clock.sleep(100 * 2 ** (attempt - 1));
      ctx.emit("retry", { operation: ctx.operation.name, attempt, status: response.status });
      response = await next(req);
    }
    return response;
  }`;

function error(source: string): TranspileError {
  try {
    parseMiddleware("m", source);
  } catch (caught: unknown) {
    if (caught instanceof TranspileError) return caught;
    throw caught;
  }
  throw new Error("expected a TranspileError");
}

test("parses a middleware with loops, await, ?? and object literals", () => {
  const fn = parseMiddleware("retry", RETRY);

  assert.deepEqual(fn.params, ["req", "next", "ctx"]);
  assert.deepEqual(fn.body.map((statement) => statement.kind), ["let", "let", "for", "return"]);
  const loop = fn.body[2];
  assert.equal(loop?.kind, "for");
  if (loop?.kind === "for") {
    assert.equal(loop.test.kind, "logical");
    assert.equal(loop.update?.kind, "assign");
    assert.deepEqual(loop.body.map((statement) => statement.kind), ["expression", "expression", "assign"]);
  }
});

test("an expression body becomes a return and a named function is accepted", () => {
  const arrow = parseMiddleware("bearer", 'async (req, next, ctx) =>\n  next(req.withHeader("authorization", `Bearer ${ctx.config.apiKey}`))');
  const named = parseMiddleware("bearer", "async function bearer(req, next, ctx) { return await next(req); }");

  assert.equal(arrow.body[0]?.kind, "return");
  assert.equal(named.body[0]?.kind, "return");
});

test("operator precedence follows JavaScript", () => {
  const fn = parseMiddleware("m", "async (a, b, c) => { const x = 1 + 2 * 3 ** 2 ** 1 - 4 / 2; return x; }");
  const init = fn.body[0]?.kind === "let" ? fn.body[0].init : undefined;

  assert.equal(render(init), "((1 + (2 * (3 ** (2 ** 1)))) - (4 / 2))");
});

test("comments, template literals, ternaries and else-if chains parse", () => {
  const source = [
    "async (req, next, ctx) => {",
    "  // a comment",
    "  /* another */",
    "  const label = `op ${ctx.operation.name}: ${1 + 1}!`;",
    "  const kind = label === 'x' ? \"a\" : label !== \"y\" ? 'b' : `c`;",
    "  if (kind === 'a') { return await next(req); } else if (kind === 'b') { throw new Error('no'); } else { return await next(req); }",
    "}",
  ].join("\n");

  const fn = parseMiddleware("m", source);

  assert.deepEqual(fn.body.map((statement) => statement.kind), ["let", "let", "if"]);
});

test("unsupported syntax fails with the rule number and line", () => {
  assert.match(error("async (req, next) => next(req)").message, /middleware m, line 1: SL-T001 a middleware takes exactly three parameters/);
  assert.match(error("async (req, next, ctx) => {\n  var x = 1;\n  return await next(req);\n}").message, /line 2: SL-T002 `var` is not supported/);
  assert.match(error("async (req, next, ctx) => {\n  const f = () => 1;\n  return await next(req);\n}").message, /line 2: SL-T002 nested functions are not supported/);
  assert.match(error("async (req, next, ctx) => {\n  switch (1) {}\n}").message, /line 2: SL-T002 `switch` is not supported/);
  assert.match(error("async (req, next, ctx) => {\n  const x = req?.url;\n  return await next(req);\n}").message, /SL-T002 optional chaining is not supported/);
  assert.match(error("async (req, next, ctx) => {\n  const { url } = req;\n  return await next(req);\n}").message, /SL-T002 destructuring is not supported/);
  assert.match(error("async (req, next, ctx) => {\n  let x;\n  return await next(req);\n}").message, /SL-T004 a variable needs an initializer/);
  assert.match(error('async (req, next, ctx) => {\n  const s = "never closed;\n}').message, /line 2: unterminated string/);
  assert.match(error('async (req, next, ctx) => {\n  const r = /a"\\/b[/]/g;\n  return next(req);\n}').message, /line 2: SL-T002 regular expressions are not supported/);
  assert.deepEqual(parseMiddleware("m", "async (req, next, ctx) => { const half = 4 / 2 / 1; return next(req); }").body.map((statement) => statement.kind), ["let", "return"]);
});

function render(node: unknown): string {
  const value = node as { kind: string; op?: string; left?: unknown; right?: unknown; value?: number };
  if (value.kind === "binary") return `(${render(value.left)} ${value.op} ${render(value.right)})`;
  if (value.kind === "number") return String(value.value);
  return value.kind;
}
