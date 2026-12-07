import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { gitHasRef, gitListFiles, gitShow } from "../src/git.ts";

test("git helpers refuse a ref or path that would be read as an option", () => {
  assert.throws(() => gitShow(process.cwd(), "--help", "package.json"), /invalid git ref/);
  assert.throws(() => gitShow(process.cwd(), "HEAD", "--output=/tmp/x"), /invalid git path/);
  assert.throws(() => gitHasRef(process.cwd(), "-p"), /invalid git ref/);
  assert.throws(() => gitListFiles(process.cwd(), "HEAD", "--all"), /invalid git path/);
});

const REPO = join(import.meta.dirname, "..", "..", "..");

test("git helpers still read a file, a ref and a directory once the arguments are checked", () => {
  assert.match(gitShow(REPO, "HEAD", "package.json") ?? "", /sdkloom-monorepo/);
  assert.equal(gitShow(REPO, "HEAD", "no-such-file.txt"), undefined);
  assert.equal(gitHasRef(REPO, "HEAD"), true);
  assert.equal(gitHasRef(REPO, "no-such-ref-for-sdkloom"), false);
  assert.ok(gitListFiles(REPO, "HEAD", "packages/cli/src").includes("git.ts"));
  assert.deepEqual(gitListFiles(REPO, "no-such-ref-for-sdkloom", "packages"), []);
});

test("git helpers refuse a ref or path with a line break, a NUL byte or nothing at all", () => {
  for (const value of ["", "a\nb", "a\rb", "a\0b"]) {
    assert.throws(() => gitHasRef(REPO, value), /invalid git ref/, JSON.stringify(value));
    assert.throws(() => gitShow(REPO, "HEAD", value), /invalid git path/, JSON.stringify(value));
    assert.throws(() => gitListFiles(REPO, value, "packages"), /invalid git ref/, JSON.stringify(value));
  }
});

test("a ref that looks like an option is a refused ref, never a git option", () => {
  for (const ref of ["--output=/tmp/sdkloom-should-not-exist", "-p", "--help"]) assert.throws(() => gitShow(REPO, ref, "package.json"), /invalid git ref/, ref);
});
