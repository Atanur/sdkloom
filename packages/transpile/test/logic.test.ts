import { test } from "node:test";
import assert from "node:assert/strict";
import type { Field, LogicFunction } from "@sdkloom/ir";
import { transpileLogic } from "../src/index.ts";

const field = (name: string, kind: "int" | "number" | "string" | "bool"): Field => ({ name, type: { kind: "primitive", name: kind }, optional: false, nullable: false });

const FEE: LogicFunction = { name: "feeCents", input: [field("amountCents", "int"), field("country", "string")], returns: { kind: "primitive", name: "int" } };
const SOURCE = '(input) => {\n  let fee = Math.ceil(input.amountCents * 0.029) + 30;\n  if (input.country !== "DE") fee += 10;\n  return fee;\n}';

test("a logic function becomes a function of its inputs in every language", () => {
  assert.match(transpileLogic(FEE, SOURCE, "python"), /^def fee_cents\(amount_cents, country\):\n/);
  assert.match(transpileLogic(FEE, SOURCE, "java"), /^static long feeCents\(long amountCents, String country\) \{\n/);
  assert.match(transpileLogic(FEE, SOURCE, "go"), /^func feeCents\(amountCents int64, country string\) \(result int64, err error\) \{\n/);
  assert.match(transpileLogic(FEE, SOURCE, "rust"), /pub fn feeCents\(amountCents: i64, country: &str\) -> Result<i64, Error> \{\n/);
  assert.match(transpileLogic(FEE, SOURCE, "rust"), /country\.to_string\(\) != String::from\("DE"\)/);
  assert.match(transpileLogic(FEE, SOURCE, "csharp"), /^public static long feeCents\(long amountCents, string country\)\n/);
});

test("the short forms and every result type transpile", () => {
  const text: LogicFunction = { name: "label", input: [field("ok", "bool"), field("ratio", "number")], returns: { kind: "primitive", name: "string" } };
  assert.match(transpileLogic(text, 'input => input.ok ? "yes" : "no"', "java"), /static String label\(boolean ok, double ratio\)/);
  assert.match(transpileLogic(text, 'function label(input) { return String(input.ratio); }', "go"), /func label\(ok bool, ratio float64\) \(result string, err error\)/);
  const half: LogicFunction = { name: "half", input: [field("n", "int")], returns: { kind: "primitive", name: "number" } };
  assert.match(transpileLogic(half, "(input) => input.n", "csharp"), /public static double half\(long n\)/);
  const flag: LogicFunction = { name: "flag", input: [field("n", "int")], returns: { kind: "primitive", name: "bool" } };
  assert.match(transpileLogic(flag, "(input) => input.n > 2", "rust"), /-> Result<bool, Error>/);
});

test("a return inside try keeps the declared type in Go and Rust", () => {
  const safe: LogicFunction = { name: "safe", input: [field("text", "string")], returns: { kind: "primitive", name: "int" } };
  const source = "(input) => {\n  try {\n    return Math.floor(Number(input.text));\n  } catch (error) {\n    return 0;\n  }\n}";
  assert.match(transpileLogic(safe, source, "go"), /func\(\) \(done bool, value int64\)/);
  assert.match(transpileLogic(safe, source, "rust"), /Result<Option<i64>, Error>/);
});

test("logic functions follow the SL-L rules", () => {
  const fails = (source: string, pattern: RegExp, logic: LogicFunction = FEE): void => assert.throws(() => transpileLogic(logic, source, "java"), pattern);
  fails("async (input) => 1", /SL-L001 a logic function takes exactly one parameter \(input\) and is not async/);
  fails("(input, other) => 1", /SL-L001/);
  fails("(input) => input.missing", /input\.missing is not an input; this logic function's input is: amountCents, country/);
  fails('(input) => "text"', /logic function feeCents, line 1: SL-L002 this logic function returns an integer; this is a string/);
  fails("(input) => input.amountCents / 2", /returns an integer; this is a number that may have a fraction \(Math\.floor or Math\.ceil makes an integer\)/);
  fails("(input) => { const country = input.country; return 1; }", /SL-L004 country is an input of this logic function; read it as input\.country/);
  fails("(input) => input.amountCents > 2", /returns a string; this is a boolean/, { ...FEE, returns: { kind: "primitive", name: "string" } });
  fails("(input) => next(input)", /next is not available/);
  fails("(input) => String(input)", /SL-L001 input is not a value; read one input as input\.<name>/);
  fails("(input) => { if (input.amountCents > 1) return 1; }", /every path must end with return or throw/);
});
