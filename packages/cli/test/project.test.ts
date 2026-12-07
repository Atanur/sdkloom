// End-to-end: init → build → build --check → test, the way an SDK author uses sdkloom.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/run.ts";
import { passedIn } from "./matrix.ts";

// Projects live under <repo>/.tmp so that "@sdkloom/core" resolves through the workspace.
const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const root = mkdtempSync(join(REPO, ".tmp", "project-"));
after(() => rmSync(root, { recursive: true, force: true }));

async function sdkloom(...argv: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, { cwd: root, out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out, err };
}

function edit(path: string, change: (text: string) => string): () => void {
  const file = join(root, path);
  const original = readFileSync(file, "utf8");
  writeFileSync(file, change(original));
  return () => writeFileSync(file, original);
}

test("init creates a project and refuses to overwrite one", async () => {
  const result = await sdkloom("init");

  assert.equal(result.code, 0, result.err.join("\n"));
  for (const file of ["sdkloom.config.ts", "sdk/index.ts", "tests/pets.test.ts", "scenarios/0001-get-pet.json", ".gitignore"]) {
    assert.ok(existsSync(join(root, file)), file);
  }
  const again = await sdkloom("init");
  assert.equal(again.code, 1);
  assert.match(again.err.join("\n"), /already contains sdkloom\.config\.ts/);
});

test("build writes the SDK, the lock and the API surface", async () => {
  const result = await sdkloom("build");

  assert.equal(result.code, 0, result.err.join("\n"));
  assert.match(result.out.join("\n"), /built generated\/typescript \(\d+ files\)/);
  assert.ok(existsSync(join(root, "generated", "typescript", "src", "client.ts")));
  assert.ok(existsSync(join(root, "sdkloom.lock.json")));
  const api = JSON.parse(readFileSync(join(root, "api.json"), "utf8")) as { name: string; doc?: string };
  assert.equal(api.name, "Petstore");
  assert.equal(api.doc, undefined);
});

test("build --check passes right after a build", async () => {
  const result = await sdkloom("build", "--check");

  assert.equal(result.code, 0, [...result.out, ...result.err].join("\n"));
  assert.deepEqual(result.out, ["build is up to date"]);
});

test("build --check catches hand-edited generated files", async () => {
  const restore = edit("generated/typescript/src/client.ts", (text) => `${text}// edited by hand\n`);
  const result = await sdkloom("build", "--check");
  restore();

  assert.equal(result.code, 1);
  assert.ok(result.out.includes("generated/typescript: modified: src/client.ts"), result.out.join("\n"));
});

test("build --check catches an outdated lock but a doc change keeps the API surface", async () => {
  const restore = edit("sdk/index.ts", (text) => text.replace("Returns one pet.", "Returns a single pet."));
  const result = await sdkloom("build", "--check");
  restore();

  assert.equal(result.code, 1);
  assert.ok(result.out.includes("sdkloom.lock.json is out of date; run sdkloom build"), result.out.join("\n"));
  assert.ok(!result.out.some((line) => line.startsWith("api.json")), result.out.join("\n"));
});

test("test runs the scenarios and the author's tests", async () => {
  const result = await sdkloom("test");

  assert.equal(result.code, 0, [...result.out, ...result.err].join("\n"));
  assert.ok(passedIn(result.out, "0001-get-pet", "typescript"), result.out.join("\n"));
  assert.ok(result.out.some((line) => /^1 case · \d+ passed · 0 failed · 0 n\/a · \d+ not run$/.test(line)), result.out.join("\n"));
  assert.ok(result.out.includes("schema round-trip"), result.out.join("\n"));
  assert.ok(passedIn(result.out, "Pet", "typescript"), result.out.join("\n"));
  assert.ok(result.out.some((line) => /^2 cases · \d+ passed · 0 failed · 0 n\/a · \d+ not run$/.test(line)), result.out.join("\n"));
  assert.ok(result.out.some((line) => /# pass 2/.test(line)), result.out.join("\n"));
  assert.ok(result.out.includes("API coverage: 1/3 operations, 1/1 error statuses, 0/0 error bodies"), result.out.join("\n"));
  assert.ok(result.out.includes("  untested operations: createPet, listPets"), result.out.join("\n"));
});

test("a failing scenario is reported with its reason", async () => {
  const file = join(root, "scenarios", "0002-wrong-name.json");
  const scenario = JSON.parse(readFileSync(join(root, "scenarios", "0001-get-pet.json"), "utf8")) as Record<string, unknown>;
  writeFileSync(file, JSON.stringify({ ...scenario, id: "0002-wrong-name", expect: { equals: { id: "p 1", name: "Max" } } }));
  const result = await sdkloom("test");
  rmSync(file);

  assert.equal(result.code, 1);
  assert.ok(result.out.some((line) => /^typescript@[\d.]+ 0002-wrong-name: wire response: expected result/.test(line)), result.out.join("\n"));
});

test("build reports definition errors clearly", async () => {
  const restore = edit("sdk/index.ts", (text) => text.replace('get("/pets/{id}"', 'get("/pets/{petId}"'));
  const result = await sdkloom("build");
  restore();

  assert.equal(result.code, 1);
  assert.match(result.err.join("\n"), /invalid SDK definition/);
  assert.match(result.err.join("\n"), /\{petId\} has no path parameter/);
});
