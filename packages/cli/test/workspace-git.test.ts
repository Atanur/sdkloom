// A workspace in one git repository with its SDKs in subdirectories: each SDK is compared with its own release tag.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { baselineRef } from "../src/commands/diff.ts";
import { run } from "../src/run.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const root = mkdtempSync(join(REPO, ".tmp", "workspace-git-"));
after(() => rmSync(root, { recursive: true, force: true }));

async function sdkloom(cwd: string, ...argv: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, { cwd, out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out, err };
}

function git(...args: string[]): void {
  const result = spawnSync("git", ["-c", "user.name=sdkloom", "-c", "user.email=sdkloom@example.invalid", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...args], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
}

const pets = join(root, "sdks", "pets");
const orders = join(root, "sdks", "orders");
const TAG_FIELD = ', tag: t.optional(t.string()) }, { doc: "A pet." }';

test("setup: two released SDKs with versions of their own, tagged per SDK", async () => {
  writeFileSync(
    join(root, "sdkloom.workspace.json"),
    JSON.stringify({ defaults: { targets: { typescript: { package: "@acme/{name}" } } }, sdks: { pets: { root: "sdks/pets" }, orders: { root: "sdks/orders" } } }),
  );
  for (const [dir, name, version] of [[pets, "pets", "1.0.0"], [orders, "orders", "2.0.0"]] as const) {
    mkdirSync(dir, { recursive: true });
    assert.equal((await sdkloom(dir, "init", "--targets", "typescript")).code, 0);
    writeFileSync(join(dir, "sdkloom.config.ts"), `import { defineConfig } from "@sdkloom/core";\n\nexport default defineConfig({ name: "${name}", version: "${version}", source: "sdk/index.ts", targets: {} });\n`);
  }
  assert.equal((await sdkloom(root, "build")).code, 0);
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "release pets 1.0.0 and orders 2.0.0");
  git("tag", "pets/v1.0.0");
  git("tag", "orders/v2.0.0");
});

test("the baseline is the SDK's own tag, then v<version>, then HEAD", () => {
  git("tag", "v9.9.9");

  assert.equal(baselineRef(pets, "1.0.0", undefined, "pets"), "pets/v1.0.0");
  assert.equal(baselineRef(orders, "9.9.9", undefined, "orders"), "v9.9.9");
  assert.equal(baselineRef(pets, "7.7.7", undefined, "pets"), "HEAD");
  assert.equal(baselineRef(pets, "1.0.0", "main", "pets"), "main");
  assert.equal(baselineRef(pets, "9.9.9", undefined), "v9.9.9");
  assert.equal(baselineRef(pets, "1.0.0", undefined), "HEAD", "outside a workspace only v<version> counts");
});

test("diff compares every SDK in its subdirectory with its own release", async () => {
  const result = await sdkloom(root, "diff");

  assert.equal(result.code, 0, result.err.join("\n"));
  assert.ok(result.out.includes("[pets] no API changes since pets/v1.0.0"), result.out.join("\n"));
  assert.ok(result.out.includes("[orders] no API changes since orders/v2.0.0"), result.out.join("\n"));
});

test("a breaking change in one SDK fails its diff, names it, and leaves the other SDK's diff to finish", async () => {
  const source = join(pets, "sdk", "index.ts");
  const original = readFileSync(source, "utf8");
  assert.ok(original.includes(TAG_FIELD));
  writeFileSync(source, original.replace(TAG_FIELD, ' }, { doc: "A pet." }'));

  const whole = await sdkloom(root, "diff", "--fail-on", "major");
  const json = await sdkloom(root, "diff", "--sdk", "pets", "--json");
  const other = await sdkloom(root, "diff", "--sdk", "orders", "--fail-on", "patch");

  assert.equal(whole.code, 1);
  assert.deepEqual(whole.out.slice(-3), ["✗ pets", "✓ orders", "workspace diff failed: 1 of 2 SDKs (pets)"]);
  assert.ok(whole.out.some((line) => line.startsWith("[pets] API changes since pets/v1.0.0:")), whole.out.join("\n"));
  assert.ok(whole.out.includes("[orders] no API changes since orders/v2.0.0"), "orders was still compared");
  assert.ok(whole.err.includes("[pets] the API changes need a major release; --fail-on major"), whole.err.join("\n"));
  assert.ok(whole.err.includes("diff failed for pets (exit 1)"));
  assert.equal((JSON.parse(json.out.join("\n")) as { bump: string }).bump, "major");
  assert.equal(other.code, 0, other.err.join("\n"));
  writeFileSync(source, original);
});

test("verify holds each SDK to its own tag: the changed one fails, the unchanged one passes", async () => {
  const source = join(pets, "sdk", "index.ts");
  const original = readFileSync(source, "utf8");
  writeFileSync(source, original.replace(TAG_FIELD, ' }, { doc: "A pet." }'));

  const changed = await sdkloom(root, "verify", "--sdk", "pets");
  writeFileSync(source, original);
  const unchanged = await sdkloom(root, "verify", "--sdk", "orders");

  assert.equal(changed.code, 1);
  assert.ok(changed.err.some((line) => line.startsWith("[pets] the API changed since pets/v1.0.0")), changed.err.join("\n"));
  assert.equal(unchanged.code, 0, unchanged.err.join("\n"));
  assert.ok(unchanged.out.includes("[orders] no API changes since orders/v2.0.0"), unchanged.out.join("\n"));
  assert.ok(unchanged.out.includes("[orders] verify passed"));
});

test("version from an SDK's directory suggests the SDK's own tag", async () => {
  const source = join(pets, "sdk", "index.ts");
  writeFileSync(source, readFileSync(source, "utf8").replace(TAG_FIELD, ' }, { doc: "A pet." }'));

  const result = await sdkloom(pets, "version", "--date", "2026-01-02");

  assert.equal(result.code, 0, result.err.join("\n"));
  assert.ok(result.out.includes("version 1.0.0 → 2.0.0. Next: commit, then tag pets/v2.0.0"), result.out.join("\n"));
});
