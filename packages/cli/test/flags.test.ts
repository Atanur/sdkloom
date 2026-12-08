// The global flags (--version, --cwd, --config) and --json on build, doctor and verify.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/run.ts";
import { SDKLOOM_VERSION } from "../src/kits.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const base = mkdtempSync(join(REPO, ".tmp", "flags-"));
after(() => rmSync(base, { recursive: true, force: true }));

interface Outcome {
  readonly code: number;
  readonly out: string[];
  readonly err: string[];
}

async function sdkloom(cwd: string, ...argv: string[]): Promise<Outcome> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, { cwd, out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out, err };
}

const project = join(base, "project");
mkdirSync(project, { recursive: true });

test("--version and -v print the sdkloom version, wherever they stand", async () => {
  assert.deepEqual((await sdkloom(project, "--version")).out, [SDKLOOM_VERSION]);
  assert.deepEqual((await sdkloom(project, "-v")).out, [SDKLOOM_VERSION]);
  assert.deepEqual((await sdkloom(project, "build", "--version")).out, [SDKLOOM_VERSION]);
});

test("--cwd runs the command in that directory, relative to where sdkloom was started", async () => {
  assert.equal((await sdkloom(base, "init", "--cwd", "project")).code, 0);

  const built = await sdkloom(base, "build", "--cwd=project");

  assert.equal(built.code, 0, built.err.join("\n"));
  assert.match(built.out.join("\n"), /built generated\/typescript/);
  assert.ok(existsSync(join(project, "sdkloom.lock.json")));
  assert.equal(existsSync(join(base, "sdkloom.lock.json")), false);
});

test("--cwd names a directory that exists", async () => {
  const result = await sdkloom(base, "build", "--cwd", "nowhere");

  assert.equal(result.code, 2);
  assert.match(result.err.join("\n"), /--cwd nowhere is not a directory/);
});

test("--config reads another config file of the project", async () => {
  copyFileSync(join(project, "sdkloom.config.ts"), join(project, "staging.config.ts"));

  const built = await sdkloom(project, "build", "--check", "--config", "staging.config.ts");
  assert.equal(built.code, 0, built.err.join("\n"));
  assert.deepEqual(built.out, ["build is up to date"]);

  const missing = await sdkloom(project, "build", "--config", "none.config.ts");
  assert.equal(missing.code, 1);
  assert.match(missing.err.join("\n"), /--config none\.config\.ts not found/);
});

test("build --json prints one document: the targets built, or the issues a check found", async () => {
  const built = await sdkloom(project, "build", "--json");
  assert.equal(built.code, 0);
  assert.equal(built.out.length, 1);
  const document = JSON.parse(built.out[0] as string) as { command: string; ok: boolean; check: boolean; targets: { name: string; outDir: string; files: number }[] };
  assert.equal(document.command, "build");
  assert.equal(document.ok, true);
  assert.equal(document.check, false);
  assert.equal(document.targets[0]?.name, "typescript");
  assert.equal(document.targets[0]?.outDir, "generated/typescript");

  rmSync(join(project, "generated"), { recursive: true, force: true });
  const checked = await sdkloom(project, "build", "--check", "--json");
  assert.equal(checked.code, 1);
  const report = JSON.parse(checked.out.join("\n")) as { ok: boolean; issues: string[] };
  assert.equal(report.ok, false);
  assert.deepEqual(report.issues, ["generated/typescript is missing; run sdkloom build"]);
  assert.equal((await sdkloom(project, "build")).code, 0);
});

test("build --json reports a project that cannot be loaded as JSON too", async () => {
  const empty = join(base, "empty");
  mkdirSync(empty, { recursive: true });

  const result = await sdkloom(empty, "build", "--json");

  assert.equal(result.code, 1);
  assert.deepEqual(result.err, []);
  const document = JSON.parse(result.out.join("\n")) as { ok: boolean; error: string };
  assert.equal(document.ok, false);
  assert.match(document.error, /sdkloom\.config\.ts not found/);
});

test("doctor --json lists the targets with their runtimes", async () => {
  const result = await sdkloom(project, "doctor", "--json");

  assert.equal(result.code, 0);
  const document = JSON.parse(result.out.join("\n")) as { ok: boolean; targets: { name: string; packageName: string; runtimes: { label: string; installed: boolean }[]; portability: string[] }[] };
  assert.equal(document.ok, true);
  assert.equal(document.targets[0]?.name, "typescript");
  assert.ok((document.targets[0]?.runtimes.length ?? 0) > 0);
  assert.match(document.targets[0]?.portability[0] ?? "", /web-standard APIs only/);
  assert.equal((await sdkloom(join(base, "empty"), "doctor", "--json")).code, 1);
});

test("verify --json reports every step with what it printed", async () => {
  writeFileSync(join(project, ".sdkloomignore"), "generated/typescript/hand-written/**\n");
  const result = await sdkloom(project, "verify", "--json");

  const document = JSON.parse(result.out.join("\n")) as { command: string; ok: boolean; steps: { name: string; passed: boolean; output: string[] }[] };
  assert.equal(document.command, "verify");
  assert.equal(document.steps[0]?.name, "build --check");
  assert.deepEqual(document.steps[0]?.output, ["build is up to date"]);
  assert.equal(document.ok, result.code === 0);
  assert.ok(document.steps.length >= 4);
});
