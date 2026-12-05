import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalJson } from "../src/canonical-json.ts";
import { createFileTree } from "../src/file-tree.ts";
import { sha256 } from "../src/hash.ts";
import { createLock, verifyLock, type LockInput } from "../src/lock.ts";

function input(order: "forward" | "reverse"): LockInput {
  const files: [string, string][] = [
    ["acme/_runtime/http.py", "def send(): pass\n"],
    ["acme/client.py", "class Client: pass\n"],
  ];
  const blocks = [
    { id: "json.decode", strategy: "stdlib-json", versions: ">=2.7", code: "def decode(): pass" },
    { id: "http.send", strategy: "urllib-request", versions: ">=3.4.3", code: "def send(): pass" },
  ];
  const trace: [string, string[]][] = [
    ["acme/_runtime/http.py", ["block:http.send"]],
    ["acme/client.py", ["ir:operations.getOrder", "ir:operations.createOrder"]],
  ];
  const ordered = <T>(items: T[]): T[] => (order === "forward" ? items : [...items].reverse());
  return {
    sdkloom: "0.1.0",
    profile: "python@3.8",
    ir: order === "forward" ? { name: "Payments", irVersion: 0 } : { irVersion: 0, name: "Payments" },
    kits: [{ name: "python", version: "0.1.0", content: "kit" }],
    blocks: ordered(blocks),
    files: createFileTree(ordered(files)),
    trace: new Map(ordered(trace)),
  };
}

test("sha256 returns the lowercase hex digest", () => {
  assert.equal(sha256(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
});

test("canonicalJson sorts keys at every level and ends with a newline", () => {
  assert.equal(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: null } }), '{\n  "a": {\n    "c": null,\n    "d": [\n      3,\n      {\n        "y": 2,\n        "z": 1\n      }\n    ]\n  },\n  "b": 1\n}\n');
});

test("canonicalJson rejects values JSON cannot represent exactly", () => {
  assert.throws(() => canonicalJson({ a: undefined }), /undefined/);
  assert.throws(() => canonicalJson(Number.NaN), /finite/);
  assert.throws(() => canonicalJson(() => 1), /function/);
});

test("the same inputs in a different order produce byte-identical locks", () => {
  assert.equal(canonicalJson(createLock(input("forward"))), canonicalJson(createLock(input("reverse"))));
});

test("the lock records blocks, files and their trace in sorted order", () => {
  const lock = createLock(input("reverse"));

  assert.deepEqual(
    lock.blocks.map((block) => block.id),
    ["http.send", "json.decode"],
  );
  assert.equal(lock.blocks[0]?.sha256, sha256("def send(): pass"));
  assert.deepEqual(lock.files, [
    { path: "acme/_runtime/http.py", sha256: sha256("def send(): pass\n"), from: ["block:http.send"] },
    { path: "acme/client.py", sha256: sha256("class Client: pass\n"), from: ["ir:operations.createOrder", "ir:operations.getOrder"] },
  ]);
  assert.equal(lock.ir.sha256, sha256(canonicalJson({ irVersion: 0, name: "Payments" })));
});

test("verifyLock accepts the files the lock was made from", () => {
  const source = input("forward");
  assert.deepEqual(verifyLock(createLock(source), source.files), []);
});

test("verifyLock reports modified, missing and unexpected files", () => {
  const lock = createLock(input("forward"));
  const edited = createFileTree([
    ["acme/_runtime/http.py", "def send(): return 1\n"],
    ["acme/extra.py", "x = 1\n"],
  ]);

  assert.deepEqual(verifyLock(lock, edited), [
    "modified: acme/_runtime/http.py",
    "missing: acme/client.py",
    "unexpected: acme/extra.py",
  ]);
});
