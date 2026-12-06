import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publishedSpecifier } from "../src/resolve-core.ts";

// An SDK project lives in its author's own repository, where node_modules has no @sdkloom/core: the sdkloom command
// must still load its definition and its tests.

const MAIN = join(import.meta.dirname, "..", "src", "main.ts");

function sdkloom(cwd: string, ...args: string[]): { status: number | null; output: string } {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "NODE_TEST_CONTEXT"));
  const result = spawnSync(process.execPath, [MAIN, ...args], { cwd, encoding: "utf8", env });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

test("a project outside the sdkloom repository builds and runs tests that import @sdkloom/core", () => {
  const root = mkdtempSync(join(tmpdir(), "sdkloom-outside-"));
  try {
    assert.equal(sdkloom(root, "init").status, 0);
    const built = sdkloom(root, "build");
    assert.equal(built.status, 0, built.output);

    writeFileSync(
      join(root, "tests", "core.test.ts"),
      [
        'import { test } from "node:test";',
        'import assert from "node:assert/strict";',
        'import { randomUUID } from "@sdkloom/core";',
        'test("core resolves", () => assert.equal(randomUUID().length, 36));',
        "",
      ].join("\n"),
    );
    const tested = sdkloom(root, "test");
    assert.match(tested.output, /ok \d+ - core resolves/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("inside the published package, .ts imports and @sdkloom packages resolve to the .js files", () => {
  const root = "file:///lib/node_modules/sdkloom/";
  const parent = `${root}packages/cli/src/main.js`;
  assert.equal(publishedSpecifier("./run.ts", parent, root), "./run.js");
  assert.equal(publishedSpecifier("../io.ts", `${root}packages/cli/src/commands/init.js`, root), "../io.js");
  assert.equal(publishedSpecifier("@sdkloom/ir", parent, root), `${root}packages/ir/src/index.js`);
  // @sdkloom/core is a real dependency; files outside the package (the author's project) are left alone.
  assert.equal(publishedSpecifier("@sdkloom/core", parent, root), undefined);
  assert.equal(publishedSpecifier("./models.ts", "file:///home/me/sdk/generated/typescript/src/index.ts", root), undefined);
  assert.equal(publishedSpecifier("./x.ts", `${root}node_modules/other/index.js`, root), undefined);
  assert.equal(publishedSpecifier("node:fs", parent, root), undefined);
});
