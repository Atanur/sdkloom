// writeBuild never deletes or writes before every output path has been checked.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createFileTree } from "@sdkloom/codegen";
import { writeBuild, type BuildResult } from "../src/build.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const base = mkdtempSync(join(REPO, ".tmp", "build-paths-"));
after(() => rmSync(base, { recursive: true, force: true }));

let counter = 0;
/** A project with a file of the user's in every place a build must not touch. */
function project(): string {
  const root = join(base, `p${counter++}`);
  for (const file of ["sdkloom.config.ts", "sdk/index.ts", "tests/a.test.ts", "scenarios/0001.json", "notes.txt", "generated/typescript/old.ts"]) {
    mkdirSync(join(root, file, ".."), { recursive: true });
    writeFileSync(join(root, file), `mine ${file}`);
  }
  return root;
}

const build = (...outDirs: string[]): BuildResult =>
  ({
    ir: {},
    targets: outDirs.map((outDir, index) => ({ language: "typescript", name: `t${index}`, outDir, files: createFileTree([["src/index.ts", "new"]]), lockFile: {} })),
    lock: "{}\n",
    api: "{}\n",
  }) as unknown as BuildResult;

const mine = (root: string): string[] => ["sdkloom.config.ts", "sdk/index.ts", "tests/a.test.ts", "scenarios/0001.json", "notes.txt", "generated/typescript/old.ts"].map((file) => readFileSync(join(root, file), "utf8"));

test("an unsafe outDir is refused and nothing is deleted or written", () => {
  for (const outDir of [".", "..", "../outside", "/tmp/x", "sdk", "sdk/generated", "tests", "scenarios/out", "node_modules/x", ".git", "sdkloom.config.ts"]) {
    const root = project();
    const before = mine(root);
    assert.throws(() => writeBuild(root, build(outDir)), /outDir/, outDir);
    assert.deepEqual(mine(root), before, outDir);
    assert.equal(existsSync(join(root, "sdkloom.lock.json")), false, outDir);
  }
});

test("an outDir behind a symbolic link that leaves the project is refused", () => {
  const root = project();
  const elsewhere = join(base, `elsewhere${counter++}`);
  mkdirSync(join(elsewhere, "keep"), { recursive: true });
  writeFileSync(join(elsewhere, "keep/file.txt"), "outside");
  symlinkSync(elsewhere, join(root, "link"));
  assert.throws(() => writeBuild(root, build("link/keep")), /symbolic link/);
  assert.throws(() => writeBuild(root, build("link")), /symbolic link/);
  assert.equal(readFileSync(join(elsewhere, "keep/file.txt"), "utf8"), "outside");
});

test("two targets may not share or nest their directories", () => {
  const root = project();
  assert.throws(() => writeBuild(root, build("generated/a", "generated/a/b")), /overlaps the outDir/);
  assert.equal(readFileSync(join(root, "generated/typescript/old.ts"), "utf8"), "mine generated/typescript/old.ts");
});

test("a build replaces the old output through a staging directory and leaves no trace of it", () => {
  const root = project();
  writeBuild(root, build("generated/typescript"));
  assert.equal(existsSync(join(root, "generated/typescript/old.ts")), false);
  assert.equal(readFileSync(join(root, "generated/typescript/src/index.ts"), "utf8"), "new");
  assert.equal(existsSync(join(root, "generated/typescript.sdkloom-staging")), false);
  assert.equal(readFileSync(join(root, "sdkloom.lock.json"), "utf8"), "{}\n");
  assert.equal(readFileSync(join(root, "notes.txt"), "utf8"), "mine notes.txt");
});

test("a file name that escapes its target fails before the old output is replaced", () => {
  const root = project();
  const bad = build("generated/typescript");
  (bad.targets[0] as unknown as { files: Map<string, string> }).files = new Map([["ok.ts", "a"], ["../../evil.ts", "b"]]);
  assert.throws(() => writeBuild(root, bad), /escapes/);
  assert.equal(readFileSync(join(root, "generated/typescript/old.ts"), "utf8"), "mine generated/typescript/old.ts");
  assert.equal(existsSync(join(root, "generated/typescript.sdkloom-staging")), false);
  assert.equal(existsSync(join(root, "evil.ts")), false);
});
