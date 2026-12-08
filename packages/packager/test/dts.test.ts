import { test } from "node:test";
import assert from "node:assert/strict";
import { toCommonJs } from "../src/cjs.ts";
import { declarations } from "../src/dts.ts";
import { matchAngle, matchClose, scan, statements } from "../src/scan.ts";

const lines = (source: string, extension: ".js" | ".cjs" = ".js"): string[] => declarations(source, "x.ts", extension).split("\n").filter((line) => line !== "" && !line.startsWith("// Type declarations"));

test("function signatures stay and bodies, initializers and unexported values go", () => {
  const output = lines(`
import { Helper, type Used, unused } from "./helper.ts";
import * as everything from "./all.ts";
const hidden = 5;
let counter = 0;
export function parse(text: string, strict = false, ...rest: number[]): Used { return helper(text) + hidden; }
export async function load(url: string): Promise<{ readonly ok: boolean }> { return { ok: true }; }
export function* ids(): Generator<number> { yield 1; }
export function pick<T extends { id: string }>(items: readonly T[], at?: number): T | undefined { return items[at ?? 0]; }
function internal(): void {}
`);
  assert.deepEqual(output, [
    'import { type Used } from "./helper.js";',
    "export declare function parse(text: string, strict?: boolean, ...rest: number[]): Used;",
    "export declare function load(url: string): Promise<{ readonly ok: boolean }>;",
    "export declare function ids(): Generator<number>;",
    "export declare function pick<T extends { id: string }>(items: readonly T[], at?: number): T | undefined;",
  ]);
});

test("specifiers of imports and re-exports follow the module format", () => {
  const source = 'export * from "./a.ts";\nexport { b, type C } from "../b.ts";\nexport type { D } from "node:fs";\nimport type { E } from "./e.ts";\nexport interface F { e: E }\n';
  assert.match(declarations(source, "x.ts"), /import type \{ E \} from "\.\/e\.js";\nexport \* from "\.\/a\.js";\nexport \{ b, type C \} from "\.\.\/b\.js";\nexport type \{ D \} from "node:fs";/);
  assert.match(declarations(source, "x.ts", ".cjs"), /export \* from "\.\/a\.cjs";/);
});

test("constants keep their annotation, or the literal or as-const shape they were written with", () => {
  const output = lines(`
export const LIMIT = 10;
export const NAME = "sdk";
export const NEGATIVE = -1;
export let mutable = "x";
export const FLAG = true;
export const KEY: symbol = Symbol.for("k");
export const SYM = Symbol("s");
export const SERVERS = { production: "https://a", sandbox: "https://b" } as const;
export const LIST = ["a", 1] as const;
export const add = (a: number, b = 1): number => a + b;
export const load = async <T,>(value: T): Promise<T> => value;
export type Name = keyof typeof SERVERS;
`);
  assert.deepEqual(output, [
    "export declare const LIMIT = 10;",
    'export declare const NAME = "sdk";',
    "export declare const NEGATIVE = -1;",
    "export declare let mutable: string;",
    "export declare const FLAG = true;",
    "export declare const KEY: symbol;",
    "export declare const SYM: symbol;",
    'export declare const SERVERS: { readonly production: "https://a"; readonly sandbox: "https://b"; };',
    'export declare const LIST: readonly ["a", 1];',
    "export declare const add: (a: number, b?: number) => number;",
    "export declare const load: <T,>(value: T) => Promise<T>;",
    "export type Name = keyof typeof SERVERS;",
  ]);
});

test("classes keep public signatures; private members, bodies and computed names go", () => {
  const output = lines(`
/** A request. */
export class Request extends Base<string> implements Printable {
  static readonly DEFAULT = 5;
  static count = 0;
  readonly method: string;
  #secret = 1;
  private cache = new Map();
  protected note?: string;
  retries = 3;
  /** The handler. */
  readonly handler = async (value: string): Promise<void> => { void value; };
  constructor(readonly url: string, private readonly key: string, public opts?: Options, size = 4) { super(); this.method = "GET"; }
  get length(): number { return 1; }
  set length(value: number) { void value; }
  header(name: string): string | undefined;
  header(name: string, value: string): Request;
  header(name: string, value?: string): string | Request | undefined { return value; }
  static of<T>(value: T): Request { return new Request(String(value), ""); }
  private hidden(): void {}
  #inner(): void {}
  [INSPECT](): unknown { return {}; }
  async *stream(): AsyncGenerator<number> { yield 1; }
  static { Request.count = 1; }
  toString(): string { return \`\${this.url}\`; }
}
export abstract class Shape { abstract area(): number; }
`);
  assert.deepEqual(output, [
    "/** A request. */",
    "export declare class Request extends Base<string> implements Printable {",
    "    static readonly DEFAULT = 5;",
    "    static count: number;",
    "    readonly method: string;",
    "    #private;",
    "    private cache;",
    "    protected note?: string;",
    "    retries: number;",
    "    /** The handler. */",
    "    readonly handler: (value: string) => Promise<void>;",
    "    readonly url: string;",
    "    private key;",
    "    opts?: Options;",
    "    constructor(url: string, key: string, opts?: Options, size?: number);",
    "    get length(): number;",
    "    set length(value: number);",
    "    header(name: string): string | undefined;",
    "    header(name: string, value: string): Request;",
    "    static of<T>(value: T): Request;",
    "    private hidden;",
    "    stream(): AsyncGenerator<number>;",
    "    toString(): string;",
    "}",
    "export declare abstract class Shape {",
    "    abstract area(): number;",
    "}",
  ]);
});

test("types a declaration refers to are declared even when they are not exported, and the module is marked", () => {
  const output = lines("interface Hidden { a: string }\ntype Alias = Hidden[];\ninterface Unused { b: number }\nexport function f(x: Alias): void {}\n");
  assert.deepEqual(output, ["interface Hidden { a: string }", "type Alias = Hidden[];", "export declare function f(x: Alias): void;", "export {};"]);
});

test("strings, templates, regular expressions and comments with brackets do not confuse the scanner", () => {
  const output = lines(
    'const re = /[{"\']/g; const text = `a ${ "}" + `${1}` } b`; // } {\n/* } */ export function f(a: string = "}"): string { return `}${a}` + re.source + (1 / 2) / 3; }\nexport interface I { x: "{" }\n',
  );
  assert.deepEqual(output, ["export declare function f(a?: string): string;", 'export interface I { x: "{" }']);
});

test("a value without a written type is refused, with the file and line", () => {
  assert.throws(() => declarations("\nexport const config = load();\n", "src/config.ts"), /src\/config\.ts:2: cannot write a declaration: config needs a type annotation/);
  assert.throws(() => declarations("export function f() { return 1; }", "f.ts"), /exported function f needs a return type/);
  assert.throws(() => declarations("export function f(a = load()): void {}", "f.ts"), /parameter "a" has a default value but no type/);
  assert.throws(() => declarations("export class A { m() { return 1; } }", "a.ts"), /method m needs a return type/);
  assert.throws(() => declarations("export class A { get g() { return 1; } }", "a.ts"), /getter g needs a type/);
  assert.throws(() => declarations("export class A { x = load(); }", "a.ts"), /property x needs a type annotation/);
  assert.throws(() => declarations("export class A { constructor(readonly x = load()) {} }", "a.ts"), /parameter "x" has a default value but no type/);
  assert.throws(() => declarations("export default function f(): void {}", "a.ts"), /export default is not supported/);
  assert.throws(() => declarations("export enum E { A }", "a.ts"), /enums are not erasable/);
  assert.throws(() => declarations("export const a: number = 1, b: number = 2;", "a.ts"), /one variable per statement/);
  assert.throws(() => declarations("export namespace N {}", "a.ts"), /cannot declare "namespace"/);
});

test("destructured and optional parameters, generics with defaults and object types in return positions are kept", () => {
  const output = lines("export function f({ a, b }: { a: string; b: number }, c?: Array<Map<string, number>>, d: <T = string>(x: T) => T = identity): { [key: string]: number } { return {}; }");
  assert.deepEqual(output, ["export declare function f({ a, b }: { a: string; b: number }, c?: Array<Map<string, number>>, d?: <T = string>(x: T) => T): { [key: string]: number };"]);
});

test("the scanner pairs brackets and angle brackets, and says when they do not pair", () => {
  const tokens = scan("f(a, [b, { c: 1 }]) < x > (y)").tokens.filter((token) => token.kind !== "space");
  assert.equal(matchClose(tokens, 1), 13);
  assert.equal(matchAngle(tokens, 14), 16);
  assert.equal(matchAngle(scan("a < b").tokens.filter((token) => token.kind !== "space"), 1), -1);
  assert.throws(() => matchClose(scan("f(a").tokens, 1), /unbalanced/);
  assert.throws(() => matchClose(scan("a").tokens, 0), /opening bracket/);
  assert.equal(statements(scan("if (a) { b(); } else { c(); }\nlet d = { e: 1 };\n{ f(); }").tokens).length, 3);
});

test("ES modules become CommonJS with live exports, and relative imports point at .cjs files", () => {
  const source = [
    'import "./side.js";',
    'import { a, b as c } from "./lib.js";',
    'import * as ns from "./ns.js";',
    'import { readFileSync } from "node:fs";',
    'export * from "./all.js";',
    'export * as grouped from "./group.js";',
    'export { one, two as second } from "./two.js";',
    "export const value = a + c + ns.x;",
    "export let counter = 0;",
    "export function bump() { counter += 1; return readFileSync; }",
    "export async function load() { return 1; }",
    "export function* ids() { yield 1; }",
    "export class Box {}",
    "function local() {}",
    "export { local, local as alias };",
    "",
  ].join("\n");
  const output = toCommonJs(source);

  assert.match(output, /^"use strict";\nObject\.defineProperty\(exports, "__esModule"/);
  for (const expected of ['require("./side.cjs");', 'const { a, b: c } = require("./lib.cjs");', 'const ns = require("./ns.cjs");', 'const { readFileSync } = require("node:fs");', '__star(exports, require("./all.cjs"));', 'const __re1 = require("./group.cjs");', 'const __re2 = require("./two.cjs");']) {
    assert.ok(output.includes(expected), expected);
  }
  assert.match(output, /"grouped": \(\) => __re1, "one": \(\) => __re2\.one, "second": \(\) => __re2\.two, "value": \(\) => value, "counter": \(\) => counter, "bump": \(\) => bump, "load": \(\) => load, "ids": \(\) => ids, "Box": \(\) => Box, "local": \(\) => local, "alias": \(\) => local/);
  assert.doesNotMatch(output, /^export /m);
});

test("CommonJS conversion refuses what it cannot keep live", () => {
  assert.throws(() => toCommonJs("export default 1;", "d.js"), /d\.js: cannot write CommonJS: export default/);
  assert.throws(() => toCommonJs('import x from "./x.js";', "d.js"), /default imports/);
  assert.throws(() => toCommonJs("export const { a } = b;", "d.js"), /does not know/);
  assert.equal(toCommonJs('import {} from "./x.js";').includes('require("./x.cjs");'), true);
});
