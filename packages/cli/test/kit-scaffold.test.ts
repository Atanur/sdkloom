// sdkloom kit init and kit ready: starting a community kit from kits/template and checking it is ready to contribute.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { kitReadiness } from "../src/commands/kit-scaffold.ts";
import { KITS_DIR } from "../src/kits.ts";
import { run } from "../src/run.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const root = mkdtempSync(join(REPO, ".tmp", "kit-scaffold-"));
after(() => rmSync(root, { recursive: true, force: true }));

async function sdkloom(...argv: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, { cwd: root, out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out, err };
}

test("kit init copies the template under the new language and says what to wire", async () => {
  const result = await sdkloom("kit", "init", "kits/zig");
  assert.equal(result.code, 0, result.err.join("\n"));
  assert.deepEqual(JSON.parse(readFileSync(join(root, "kits", "zig", "kit.json"), "utf8")), { name: "zig", language: "zig", version: "0.0.0", supports: ">=3.8" });
  assert.match(result.out.join("\n"), /add zig to the language table of packages\/cli\/src\/commands\/kit-check\.ts/);
  assert.equal((await sdkloom("kit", "init", "kits/zig")).code, 1, "not into a non-empty directory");
  assert.equal((await sdkloom("kit", "init", "kits/x", "--language", "Bad-Name")).code, 2);
  assert.equal((await sdkloom("kit", "init")).code, 2);
});

test("kit ready lists the template leftovers and a failing kit check for a fresh copy", async () => {
  const result = await sdkloom("kit", "ready", "kits/zig");
  assert.equal(result.code, 1);
  const text = result.out.join("\n");
  assert.match(text, /✗ layout: /);
  assert.match(text, /src\/example\.py LAYOUT006 still has template content/);
  assert.match(text, /✗ sdkloom kit check passes/);
  assert.match(text, /is not ready yet; see kits\/README\.md$/);
  assert.equal((await sdkloom("kit", "ready")).code, 2);
});

test("a python-language copy with real-looking content passes layout and kit check", async () => {
  assert.equal((await sdkloom("kit", "init", "kits/py2", "--language", "python")).code, 0);
  const source = join(root, "kits", "py2", "src", "example.py");
  writeFileSync(source, readFileSync(source, "utf8").replace("# Skeleton kit file: copy kits/template to kits/<your-language> and replace everything below.\n", "").replaceAll("TEMPLATE-EXAMPLE-001", "SDKL-EXAMPLE-001"));
  writeFileSync(join(root, "kits", "allowed-sources.json"), JSON.stringify({ sources: ["docs.example.org"] }));
  const json = JSON.parse((await sdkloom("kit", "ready", "kits/py2", "--json")).out.join("\n")) as { command: string; checklist: { item: string; done: boolean }[]; layout: { code: string }[] };
  assert.equal(json.command, "kit ready");
  // docs.example.org is still a template marker: a real kit cites a primary source instead.
  assert.ok(json.layout.length > 0 && json.layout.every((issue) => issue.code === "LAYOUT006"));
  assert.equal(json.checklist.find((entry) => entry.item === "sdkloom kit check passes")?.done, true);
});

test("the repository's own template is a valid skeleton, and a built-in kit is fully wired", () => {
  const template = kitReadiness(join(KITS_DIR, "template"), "kits/template", join(REPO, "examples", "kits", "allowed-sources.json"));
  assert.deepEqual(template.layout, []);
  assert.equal(template.ready, true);
  const go = kitReadiness(join(KITS_DIR, "go"), "kits/go");
  assert.deepEqual(go.checklist.filter((entry) => !entry.done).map((entry) => entry.item), []);
  assert.ok(go.checklist.length >= 8);
});
