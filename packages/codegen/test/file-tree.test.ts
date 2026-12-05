import { test } from "node:test";
import assert from "node:assert/strict";
import { createFileTree } from "../src/file-tree.ts";

test("sorts paths regardless of insertion order", () => {
  const tree = createFileTree([
    ["src/b.py", "b"],
    ["README.md", "r"],
    ["src/a.py", "a"],
  ]);

  assert.deepEqual([...tree.keys()], ["README.md", "src/a.py", "src/b.py"]);
});

test("rejects duplicate paths", () => {
  assert.throws(
    () =>
      createFileTree([
        ["a.py", "1"],
        ["a.py", "2"],
      ]),
    /duplicate path a\.py/,
  );
});

test("rejects paths that are not relative POSIX paths", () => {
  for (const path of ["/abs.py", "../up.py", "a/../b.py", "win\\path.py", "", "a//b.py", "./a.py"]) {
    assert.throws(() => createFileTree([[path, "x"]]), /invalid path/, path);
  }
});

test("rejects contents with CR line endings", () => {
  assert.throws(() => createFileTree([["a.py", "x\r\n"]]), /CR/);
});
