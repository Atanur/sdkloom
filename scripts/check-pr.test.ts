import { test } from "node:test";
import assert from "node:assert/strict";
import { isCode, isTest, quickTests, typecheckCommand, untested } from "./check-pr.ts";

test("code and test paths are told apart", () => {
  assert.equal(isCode("packages/cli/src/commands/init.ts"), true);
  assert.equal(isCode("kits/python/src/http.py"), true);
  assert.equal(isCode("scripts/pack-npm.ts"), true);
  assert.equal(isCode("README.md"), false);
  assert.equal(isCode("site/src/pages/index.astro"), false);
  assert.equal(isTest("packages/cli/test/cli.test.ts"), true);
  assert.equal(isTest("examples/payments/scenarios/0001-create-payment.json"), true);
  assert.equal(isTest("scripts/check-pr.test.ts"), true);
  assert.equal(isCode("scripts/check-pr.test.ts"), false);
});

test("a code change needs a test change; docs alone need none", () => {
  assert.deepEqual(untested(["packages/cli/src/commands/init.ts", "packages/cli/src/run.ts"]), ["packages/cli/src/commands/init.ts", "packages/cli/src/run.ts"]);
  assert.deepEqual(untested(["packages/cli/src/commands/init.ts", "packages/cli/test/cli.test.ts"]), []);
  assert.deepEqual(untested(["README.md", "site/src/pages/start.astro"]), []);
  assert.deepEqual(untested([".github/workflows/ci.yml", "CONTRIBUTING.md", ".github/dependabot.yml"]), []);
});

test("tests that run other toolchains are left to npm run verify", () => {
  const files = [
    ["packages/ir/test/ir.test.ts", "assert.equal(1, 1)"],
    ["packages/gen-go/test/go.test.ts", "spawnSync('go', ['build'])"],
    ["packages/cli/test/java.test.ts", "await run(['test'])"],
  ] as const;
  assert.deepEqual(quickTests(files), ["packages/ir/test/ir.test.ts"]);
});

test("the typecheck runs the compiler through node, never through npx (npx.cmd cannot be spawned on Windows)", () => {
  const [command, args] = typecheckCommand("/repo");

  assert.equal(command, process.execPath);
  assert.deepEqual(args.slice(1), ["--noEmit", "-p", "tsconfig.json"]);
  assert.match(args[0] ?? "", /typescript[\\/]bin[\\/]tsc$/);
});
