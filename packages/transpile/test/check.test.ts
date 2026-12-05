import { test } from "node:test";
import assert from "node:assert/strict";
import type { Field } from "@sdkloom/ir";
import { checkMiddleware, parseMiddleware } from "../src/index.ts";

const CONFIG: readonly Field[] = [
  { name: "apiKey", type: { kind: "primitive", name: "secret" }, optional: false, nullable: false },
  { name: "maxRetries", type: { kind: "primitive", name: "int" }, optional: true, nullable: false },
];

function check(body: string): void {
  checkMiddleware(parseMiddleware("m", `async (req, next, ctx) => {\n${body}\n}`), CONFIG);
}

function fails(body: string, pattern: RegExp): void {
  assert.throws(() => check(body), pattern);
}

test("the payments middleware type-checks", () => {
  check(
    [
      "  const start = ctx.clock.now();",
      "  const maxRetries = ctx.config.maxRetries ?? 2;",
      '  let response = await next(req.withHeader("authorization", `Bearer ${ctx.config.apiKey}`));',
      "  for (let attempt = 1; attempt <= maxRetries && (response.status === 429 || response.status >= 500); attempt += 1) {",
      "    await ctx.clock.sleep(100 * 2 ** (attempt - 1));",
      '    ctx.emit("retry", { operation: ctx.operation.name, attempt, status: response.status, ms: ctx.clock.now() - start });',
      "    response = await next(req);",
      "  }",
      "  return response;",
    ].join("\n"),
  );
});

test("state, json, errors and Math type-check", () => {
  check(
    [
      '  const cached = ctx.state.get("token");',
      "  if (cached !== undefined) {",
      '    return await next(req.withHeader("authorization", String(cached)));',
      "  }",
      "  try {",
      '    const answer = await ctx.send(ctx.request("POST", "https://auth.example.com/token"));',
      "    const body = await answer.json();",
      '    ctx.state.set("token", body.token, { ttlMs: Math.max(0, Math.floor(Number(String(body.expiresIn)) * 1000) - 5000) });',
      '    return await next(req.withHeader("authorization", `Bearer ${body.token}`));',
      "  } catch (error) {",
      '    throw new Error("token failed: " + error.message);',
      "  }",
    ].join("\n"),
  );
});

test("conditions must be booleans", () => {
  fails('  const token = ctx.state.get("t");\n  if (token) { return await next(req); }\n  return await next(req);', /line 3: SL-T005 conditions must be booleans/);
  fails("  const n = 1;\n  while (n) { break; }\n  return await next(req);", /SL-T005/);
  fails("  const ok = !ctx.operation.name;\n  return await next(req);", /SL-T005/);
});

test("variables keep their type and need a real initializer", () => {
  fails('  let n = 1;\n  n = "x";\n  return await next(req);', /line 3: SL-T004 n is a number; it cannot hold a string/);
  fails("  let n = null;\n  return await next(req);", /SL-T004 null and undefined are not initializers/);
  fails("  const n = 1;\n  n += 1;\n  return await next(req);", /SL-T004 n is a constant/);
  fails("  let n = 1;\n  let n = 2;\n  return await next(req);", /SL-T004 n is already declared/);
  fails("  for (const h of [1]) {\n    ctx.emit(\"x\", {});\n  }\n  const h = 2;\n  return await next(req);", /SL-T004 h is already declared/);
});

test("await is written exactly where it is needed", () => {
  fails("  const response = next(req);\n  return response;", /SL-T012 next\(…\) must be awaited/);
  check("  return next(req);");
  fails("  const now = await ctx.clock.now();\n  return await next(req);", /SL-T012 await is only used on/);
  fails("  ctx.clock.sleep(5);\n  return await next(req);", /SL-T012 ctx.clock.sleep\(…\) must be awaited/);
});

test("only known names and members exist", () => {
  fails("  const t = Date.now();\n  return await next(req);", /SL-T010 Date is not available/);
  fails("  const b = req.body;\n  return await next(req);", /SL-T011 a request has no member body/);
  fails("  const k = ctx.config.secret;\n  return await next(req);", /SL-T011 ctx.config has no field secret; this middleware's config is: apiKey, maxRetries/);
  fails("  const r = await next(req);\n  const s = r.statusCode;\n  return r;", /SL-T011 a response has no member statusCode/);
});

test("numbers, nullish values and equality are checked", () => {
  fails("  const n = ctx.config.maxRetries + 1;\n  return await next(req);", /SL-T007 ctx.config.maxRetries may be undefined; use \?\? first/);
  fails('  const x = (await next(req)).status === "200";\n  return await next(req);', /SL-T006 compares a number with a string/);
  fails('  const x = ctx.clock.now() ?? 1;\n  return await next(req);', /SL-T008 the left side of \?\? must be a variable, a property read or a header or state read/);
});

test("every path ends with return or throw", () => {
  fails('  if (ctx.operation.name === "a") {\n    return await next(req);\n  }', /line 1: SL-T003 every path must end with return or throw/);
  check('  if (ctx.operation.name === "a") {\n    return await next(req);\n  } else {\n    throw new Error("no");\n  }');
});

test("review: absent values, string += and handed-back promises inside try are rejected", () => {
  fails("  try {\n    return next(req);\n  } catch (error) {\n    throw new Error(error.message);\n  }", /line 3: SL-T012 inside try, write `return await …`/);
  fails('  let s = "a";\n  s += 5;\n  return await next(req);', /SL-T009 s \+= needs a string/);
  fails("  return await next(req.withHeader(\"x\", `${ctx.config.maxRetries}`));", /SL-T009 ctx.config.maxRetries may be undefined/);
  fails('  const h = "v: " + req.header("x");\n  return await next(req);', /SL-T009 this value may be undefined/);
  fails('  const h = String(req.header("x"));\n  return await next(req);', /SL-T009/);
  check('  const h = String(req.header("x") ?? "none");\n  let s = "a";\n  s += String(5);\n  return await next(req.withHeader("x", h + s));');
});

test("review: names that collide in Python are rejected", async () => {
  const { emitPython } = await import("../src/index.ts");
  const checked = checkMiddleware(parseMiddleware("m", "async (req, next, ctx) => {\n  const fooBar = 1;\n  const foo_bar = 2;\n  return next(req);\n}"), CONFIG);
  assert.throws(() => emitPython(checked, (name) => name), /line 3: SL-T004 fooBar and foo_bar are both foo_bar in Python/);
  const builtins = emitPython(checkMiddleware(parseMiddleware("m", "async (req, next, ctx) => {\n  const max = 3;\n  const str = Math.max(max, 2);\n  return next(req);\n}"), CONFIG), (name) => name);
  assert.match(builtins, /max_ = 3\n    str_ = max\(max_, 2\)/);
});

test("JSON.parse reads JSON text as a JSON value; other JSON members are not available", () => {
  check(['  const meta = JSON.parse(req.header("x-meta") ?? "{}");', '  return next(req.withHeader("x-count", String(Number(meta.count) + 1)));'].join("\n"));
  fails('  const text = JSON.stringify({ a: 1 });\n  return next(req);', /SL-T010 JSON\.stringify is not available; use JSON\.parse/);
  fails('  const meta = JSON.parse("{}", "x");\n  return next(req);', /JSON\.parse takes 1 argument/);
});
