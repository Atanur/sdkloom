// sdkloom workspace check: a portfolio of an API SDK and a logic-only package, validated across SDKs.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { packageClashes } from "../src/portfolio.ts";
import { run } from "../src/run.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const root = mkdtempSync(join(REPO, ".tmp", "portfolio-"));
after(() => rmSync(root, { recursive: true, force: true }));

async function sdkloom(cwd: string, ...argv: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, { cwd, out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out, err };
}

const manifest = (sdks: Record<string, unknown>): void => writeFileSync(join(root, "sdkloom.workspace.json"), `${JSON.stringify({ sdks }, null, 2)}\n`);

test("workspace check lists every SDK with its kind, version and packages", async () => {
  mkdirSync(join(root, "sdks", "pets"), { recursive: true });
  mkdirSync(join(root, "sdks", "pricing"), { recursive: true });
  assert.equal((await sdkloom(join(root, "sdks", "pets"), "init", "--empty")).code, 0);
  assert.equal((await sdkloom(join(root, "sdks", "pricing"), "init", "--logic-only", "--empty")).code, 0);
  manifest({ pets: { root: "sdks/pets" }, pricing: { root: "sdks/pricing" } });

  const text = await sdkloom(root, "workspace", "check");
  assert.equal(text.code, 0, text.out.concat(text.err).join("\n"));
  assert.match(text.out.join("\n"), /✓ pets \(sdks\/pets\) api 0\.1\.0: 3 operations, 0 logic functions; typescript petstore-sdk/);
  assert.match(text.out.join("\n"), /✓ pricing \(sdks\/pricing\) logic-only 0\.1\.0: 0 operations, 2 logic functions; typescript pricing-logic/);
  assert.equal(text.out.at(-1), "workspace check passed");

  const json = JSON.parse((await sdkloom(root, "workspace", "check", "--json")).out.join("\n")) as { command: string; ok: boolean; sdks: { name: string; kind: string }[] };
  assert.equal(json.command, "workspace check");
  assert.deepEqual(json.sdks.map((sdk) => [sdk.name, sdk.kind]), [["pets", "api"], ["pricing", "logic-only"]]);
});

test("two SDKs publishing one package name, and an SDK without a project, fail the check", async () => {
  const pricing = join(root, "sdks", "pricing", "sdkloom.config.ts");
  writeFileSync(pricing, readFileSync(pricing, "utf8").replace('package: "pricing-logic"', 'package: "petstore-sdk"'));
  mkdirSync(join(root, "sdks", "empty"), { recursive: true });
  manifest({ pets: { root: "sdks/pets" }, pricing: { root: "sdks/pricing" }, empty: { root: "sdks/empty" } });

  const result = await sdkloom(root, "workspace", "check");
  assert.equal(result.code, 1);
  const text = result.out.join("\n");
  assert.match(text, /✗ empty: sdks\/empty has no sdkloom\.config\.ts; run sdkloom init there/);
  assert.match(text, /✗ typescript package petstore-sdk is published by pets and pricing; every SDK needs its own name/);
  assert.match(text, /workspace check failed: 2 problems$/);
});

test("outside a workspace, and with an unknown subcommand, it says how to use it", async () => {
  const outside = await sdkloom(join(root, "sdks", "pets"), "workspace", "check");
  assert.equal(outside.code, 1);
  assert.match(outside.err.join("\n"), /no sdkloom\.workspace\.json or sdkloom\.workspace\.ts/);
  assert.equal((await sdkloom(root, "workspace", "list")).code, 2);
});

test("package clashes compare within a language, variants included", () => {
  assert.deepEqual(packageClashes([{ name: "a", packages: { python: "x" } }, { name: "b", packages: { typescript: "x" } }]), []);
  assert.equal(packageClashes([{ name: "a", packages: { "java-jdk8": "g:x" } }, { name: "b", packages: { java: "g:x" } }]).length, 1);
});
