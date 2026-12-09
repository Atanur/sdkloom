import { test } from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { containedPath } from "../src/io.ts";

test("containedPath keeps a target inside its root and refuses absolute or dot-dot paths", () => {
  assert.equal(containedPath("/work", "dist/sdk", "target"), resolve("/work", "dist", "sdk"));
  for (const path of ["", ".", "..", "../evil", "dist/../../evil", "/etc/passwd", "dist\0x"]) {
    assert.throws(() => containedPath("/work", path, "target"), /target/, path);
  }
});
