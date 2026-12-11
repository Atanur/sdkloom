// sdkloom release check and sdkloom ci github on a fresh project.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/run.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const root = mkdtempSync(join(REPO, ".tmp", "release-check-"));
after(() => rmSync(root, { recursive: true, force: true }));

async function sdkloom(...argv: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, { cwd: root, out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out, err };
}

test("release check blocks an unbuilt project without a license and names the fixes", async () => {
  assert.equal((await sdkloom("init")).code, 0);
  const result = await sdkloom("release", "check");
  assert.equal(result.code, 1);
  const text = result.out.join("\n");
  assert.match(text, /✗ publish\.license is missing → add publish\.license to sdkloom\.config\.ts/);
  assert.match(text, /✗ the generated files differ from a fresh build: .* → sdkloom build/);
  assert.match(text, /provenance:\n {2}typescript → npm: none;/);
  assert.match(text, /not ready: 2 blockers$/);
});

test("release check passes once built with metadata, and --json carries checks, evidence and provenance", async () => {
  const config = join(root, "sdkloom.config.ts");
  writeFileSync(config, readFileSync(config, "utf8").replace('source: "sdk/index.ts",', 'source: "sdk/index.ts",\n  publish: { license: "Apache-2.0", repository: "https://github.com/acme/petstore" },'));
  assert.equal((await sdkloom("build")).code, 0);
  const result = await sdkloom("release", "check", "--json");
  assert.equal(result.code, 0, result.out.join("\n"));
  const report = JSON.parse(result.out.join("\n")) as { command: string; ok: boolean; checks: { id: string }[]; evidence: string[]; provenance: { status: string }[]; registries: { status: string }[] };
  assert.equal(report.command, "release check");
  assert.equal(report.ok, true);
  assert.ok(report.checks.some((check) => check.id === "build.reproducible"));
  assert.match(report.evidence[0] ?? "", /^typescript: petstore-sdk@0\.1\.0, locked output sha256 [0-9a-f]{64}$/);
  assert.deepEqual(report.registries.map((item) => item.status), ["pending"]);
  assert.equal((await sdkloom("release")).code, 2);
});

test("ci github writes the workflow once, checks it, and refuses to overwrite edits without --force", async () => {
  const written = await sdkloom("ci", "github", "--provenance");
  assert.equal(written.code, 0, written.err.join("\n"));
  const file = join(root, ".github", "workflows", "sdkloom-release.yml");
  assert.ok(existsSync(file));
  assert.match(readFileSync(file, "utf8"), /attest-build-provenance/);
  assert.match(written.out.join("\n"), /add these repository secrets: NPM_TOKEN/);
  assert.equal((await sdkloom("ci", "github", "--provenance", "--check")).code, 0);
  assert.equal((await sdkloom("ci", "github", "--check")).code, 1, "without --provenance the text differs");
  writeFileSync(file, "edited\n");
  assert.equal((await sdkloom("ci", "github", "--provenance")).code, 1);
  assert.equal((await sdkloom("ci", "github", "--provenance", "--force")).code, 0);
  assert.equal((await sdkloom("ci", "gitlab")).code, 2);
});
