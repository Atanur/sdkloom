// The string and array methods (SL-T014 to SL-T016): every sample transpiles to all six languages, each method becomes the
// target's helper, and what the languages would disagree on is refused with its rule.

import { test } from "node:test";
import assert from "node:assert/strict";
import type { Field, LogicFunction } from "@sdkloom/ir";
import { pythonName, transpileLogic, transpileMiddleware, type Target } from "../src/index.ts";
import { STRING_SAMPLES } from "./samples/strings.ts";

const TARGETS: readonly Target[] = ["python", "java", "go", "rust", "csharp"];
const text = (name: string): Field => ({ name, type: { kind: "primitive", name: "string" }, optional: false, nullable: false });
const middleware = (body: string) => ({ name: "m", config: [text("x")], source: `async (req, next, ctx) => {\n${body}\n  return next(req);\n}` });
const rejects = (body: string, pattern: RegExp): void => assert.throws(() => transpileMiddleware(middleware(body), "java"), pattern);

test("every string sample transpiles in all six languages", () => {
  for (const sample of STRING_SAMPLES) {
    for (const target of TARGETS) {
      const code = transpileMiddleware({ name: sample.name, source: sample.fn.toString(), config: sample.config }, target, { configKey: pythonName });
      assert.ok(code.length > 0, `${sample.name} in ${target}`);
    }
  }
});

test("each method becomes the helper of the target", () => {
  const source = {
    name: "m",
    config: [text("x")],
    source: 'async (req, next, ctx) => {\n  const t = ctx.config.x.trim();\n  const parts = t.toLowerCase().split(",").toSorted();\n  let n = parts.length + t.length + t.indexOf("a");\n  for (const part of parts) n += part.slice(1, 3).length;\n  return next(req.withHeader("x", parts.join(";") + String(n) + t.replace("a", "b")));\n}',
  };
  assert.match(transpileMiddleware(source, "python"), /js_trim\(ctx\.config\["x"\]\)[\s\S]*js_sort_strings\(t\.lower\(\)\.split\(","\)\)[\s\S]*len\(parts\)[\s\S]*js_index_of\(t, "a"\)[\s\S]*js_slice\(part, 1, 3\)[\s\S]*";"\.join\(parts\)[\s\S]*t\.replace\("a", "b", 1\)/);
  assert.match(transpileMiddleware(source, "java"), /Js\.trim\(.*\)[\s\S]*Js\.sortStrings\(Js\.split\(t\.toLowerCase\(java\.util\.Locale\.ROOT\), ","\)\)[\s\S]*for \(Object part\$item : Js\.iterate\(parts\)\)[\s\S]*final String part = \(String\) part\$item;[\s\S]*Js\.slice\(part, 1L, 3L\)[\s\S]*Js\.join\(parts, ";"\)[\s\S]*Js\.replaceFirst\(t, "a", "b"\)/);
  assert.match(transpileMiddleware(source, "go"), /sdkruntime\.JsTrim\([\s\S]*sdkruntime\.Must\(sdkruntime\.JsSortStrings\(sdkruntime\.JsSplit\(sdkruntime\.JsLower\(t\), ","\)\)\)[\s\S]*range sdkruntime\.Iterate\(parts\)[\s\S]*part := sdkruntime\.ToStr\(part__raw\)[\s\S]*sdkruntime\.JsSlice\(part, int64\(1\), int64\(3\)\)[\s\S]*sdkruntime\.JsReplaceFirst\(t, "a", "b"\)/);
  assert.match(transpileMiddleware(source, "rust"), /js_trim\(&[\s\S]*js_sort_strings\(&js_split\(&js_lower\(&t\), &String::from\(","\)\)\)\?[\s\S]*for part in parts\.clone\(\) \{\s*let part: String = to_string\(&part\)\?;[\s\S]*js_slice\(&part, 1_i64, Some\(3_i64\)\)[\s\S]*js_replace_first\(&t, &String::from\("a"\), &String::from\("b"\)\)/);
  assert.match(transpileMiddleware(source, "csharp"), /Js\.Trim\([\s\S]*Js\.SortStrings\(Js\.Split\(Js\.Lower\(t\), ","\)\)[\s\S]*foreach \(var part__raw in Js\.ToList\(parts\)\)[\s\S]*var part = Js\.ToStr\(part__raw\);[\s\S]*Js\.Slice\(part, 1L, 3L\)[\s\S]*Js\.ReplaceFirst\(t, "a", "b"\)/);
});

test("sorting numbers takes the comparison, in either direction", () => {
  const source = { name: "m", config: [], source: "async (req, next, ctx) => {\n  const up = [3, 1, 2].toSorted((a, b) => a - b);\n  const down = [3, 1, 2].toSorted((p, q) => q - p);\n  ctx.emit(\"n\", { up, down });\n  return next(req);\n}" };
  assert.match(transpileMiddleware(source, "python"), /js_sort_numbers\(\[3, 1, 2\], False\)[\s\S]*js_sort_numbers\(\[3, 1, 2\], True\)/);
  assert.match(transpileMiddleware(source, "go"), /JsSortNumbers\(.*, false\)[\s\S]*JsSortNumbers\(.*, true\)/);
  assert.match(transpileMiddleware(source, "csharp"), /Js\.SortNumbers\(.*, false\)[\s\S]*Js\.SortNumbers\(.*, true\)/);
});

test("a logic function may use the methods on its string inputs", () => {
  const logic: LogicFunction = { name: "normalizePath", input: [text("path")], returns: { kind: "primitive", name: "string" } };
  const source = '(input) => "/" + input.path.trim().toLowerCase().split("/").join("/").replaceAll("//", "/").slice(0, 100)';
  assert.match(transpileLogic(logic, source, "python"), /def normalize_path\(path\):\n    return \("\/" \+ js_slice\("\/"\.join\(js_trim\(path\)\.lower\(\)\.split\("\/"\)\)\.replace\("\/\/", "\/"\), 0, 100\)\)/);
  assert.match(transpileLogic(logic, source, "go"), /sdkruntime\.JsSlice\(sdkruntime\.JsReplaceAll\(sdkruntime\.Must\(sdkruntime\.JsJoin\(sdkruntime\.JsSplit\(sdkruntime\.JsLower\(sdkruntime\.JsTrim\(path\)\), "\/"\), "\/"\)\), "\/\/", "\/"\), int64\(0\), int64\(100\)\)/);
});

test("what the languages would disagree on is refused (SL-T014)", () => {
  rejects('  const a = ctx.config.x.padStart(3);', /SL-T014 a string has no method padStart; the methods are split, startsWith, endsWith, includes, indexOf, slice, toLowerCase, toUpperCase, trim, replace, replaceAll/);
  rejects('  const a = ctx.config.x.startsWith(1);', /SL-T014 string\.startsWith needs a string here; this is a number/);
  rejects('  const a = ctx.config.x.slice(0.5);', /SL-T014 string\.slice needs whole numbers; this is a number that may have a fraction/);
  rejects('  const a = req.header("x").trim();', /SL-T014 req\.header\("x"\)|SL-T014 .* may be undefined; use \?\? first/);
  rejects('  const a = ctx.config.x.size;', /SL-T011 a string has no member size; use length/);
  rejects('  const a = [1, 2].length.trim();', /SL-T011 a number has no method trim/);
});

test("a JSON value has no length or string methods of its own: convert it first", async () => {
  const withBody = (body: string) => ({ name: "m", config: [], source: `async (req, next, ctx) => {\n  const answer = await next(req);\n  const data = await answer.json();\n${body}\n  return answer;\n}` });
  assert.throws(() => transpileMiddleware(withBody("  const n = data.items.length;"), "java"), /SL-T014 data\.items\.length is not available on a JSON value; write String\(data\.items\)\.length/);
  assert.throws(() => transpileMiddleware(withBody("  const n = data.name.trim();"), "java"), /SL-T014 data\.name is a JSON value, whose type is only known at run time, so trim is not available; for text write String\(data\.name\)\.trim/);
  assert.match(transpileMiddleware(withBody("  const n = String(data.name).trim().length;"), "java"), /Js\.trim\(Js\.str\(/);
});

test("a pattern the languages read differently must be literal text (SL-T015)", () => {
  rejects('  const a = ctx.config.x.split("");', /SL-T015 string\.split takes literal text that is not empty here/);
  rejects('  const a = ctx.config.x.split(ctx.config.x);', /SL-T015 string\.split takes literal text/);
  rejects('  const a = ctx.config.x.replace(ctx.config.x, "y");', /SL-T015 string\.replace takes literal text/);
  rejects('  const a = ctx.config.x.replaceAll("a", ctx.config.x);', /SL-T015 string\.replaceAll takes literal text/);
  rejects('  const a = ctx.config.x.replace("a", "$&");', /SL-T015 string\.replace does not take \$ in its replacement/);
  rejects('  const a = ctx.config.x.replace("", "y");', /SL-T015 string\.replace takes literal text that is not empty/);
});

test("arrays join and sort only what every language orders the same (SL-T016)", () => {
  rejects('  const a = [1, 2].toSorted();', /SL-T016 toSorted\(\) sorts an array of strings; for numbers write toSorted\(\(a, b\) => a - b\)/);
  rejects('  const a = [1, 2].join(",");', /SL-T016 join needs an array of strings/);
  rejects('  const a = ["b"].toSorted((a, b) => a * b);', /SL-T016 the only function allowed is the comparison of toSorted/);
  rejects('  const a = ["b"].toSorted((a, b) => { return a - b; });', /SL-T016/);
  rejects('  const a = ["b"].toSorted((a, a) => a - a);', /SL-T016/);
  rejects('  const a = ["b"].map((a) => a);', /SL-T016 the only function allowed is the comparison of toSorted/);
  rejects('  const a = ctx.config.x.split(",");\n  const b = [1, 2];\n  let c = a;\n  c = b;', /SL-T004 c is an array of strings; it cannot hold an array of mixed values/);
});

test("an array of strings keeps its element type through conditionals, so for … of reads strings", () => {
  const source = {
    name: "m",
    config: [text("x")],
    source: 'async (req, next, ctx) => {\n  const parts = ctx.config.x === "" ? ["-"] : ctx.config.x.split(",");\n  let total = 0;\n  for (const part of parts) total += part.length;\n  return next(req.withHeader("n", String(total)));\n}',
  };
  assert.match(transpileMiddleware(source, "java"), /final String part = \(String\) part\$item;/);
});
