import { test } from "node:test";
import assert from "node:assert/strict";
import { gitHasRef, gitListFiles, gitShow } from "../src/git.ts";

test("git helpers refuse a ref or path that would be read as an option", () => {
  assert.throws(() => gitShow(process.cwd(), "--help", "package.json"), /invalid git ref/);
  assert.throws(() => gitShow(process.cwd(), "HEAD", "--output=/tmp/x"), /invalid git path/);
  assert.throws(() => gitHasRef(process.cwd(), "-p"), /invalid git ref/);
  assert.throws(() => gitListFiles(process.cwd(), "HEAD", "--all"), /invalid git path/);
});
