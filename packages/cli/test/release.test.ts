// Release flow: diff against the last release and version with CHANGELOG and migration guide.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/run.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const root = mkdtempSync(join(REPO, ".tmp", "release-"));
after(() => rmSync(root, { recursive: true, force: true }));

async function sdkloom(...argv: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, { cwd: root, out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out, err };
}

function git(...args: string[]): void {
  const result = spawnSync("git", ["-c", "user.name=sdkloom", "-c", "user.email=sdkloom@example.invalid", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...args], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
}

const definition = (): string => readFileSync(join(root, "sdk", "index.ts"), "utf8");
const PET = 'const Pet = model("Pet", { id: t.string({ doc: "Pet id." }), name: t.string(), tag: t.optional(t.string()) }, { doc: "A pet." });';

test("setup: a released project", async () => {
  assert.equal((await sdkloom("init")).code, 0);
  assert.equal((await sdkloom("build")).code, 0);
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "release: v0.1.0");
  git("tag", "v0.1.0");
  assert.ok(definition().includes(PET));
});

test("diff: removing a field is major, adding an optional field is minor", async () => {
  const original = definition();
  writeFileSync(join(root, "sdk", "index.ts"), original.replace(PET, PET.replace(", tag: t.optional(t.string())", "")));
  const removed = await sdkloom("diff");
  writeFileSync(join(root, "sdk", "index.ts"), original.replace(PET, PET.replace("tag: t.optional(t.string())", "tag: t.optional(t.string()), age: t.optional(t.int())")));
  const added = await sdkloom("diff");
  writeFileSync(join(root, "sdk", "index.ts"), original);
  const none = await sdkloom("diff");

  assert.equal(removed.code, 0, removed.err.join("\n"));
  assert.ok(removed.out.includes("API changes since v0.1.0:"), removed.out.join("\n"));
  assert.ok(removed.out.some((line) => /FIELD-REMOVED +types\.Pet\.tag: field tag was removed \[major\]/.test(line)), removed.out.join("\n"));
  assert.ok(removed.out.includes("needs a major release (typescript major): 0.1.0 → 0.2.0"), removed.out.join("\n"));
  assert.ok(added.out.includes("needs a minor release (typescript minor): 0.1.0 → 0.1.1"), added.out.join("\n"));
  assert.ok(none.out.includes("no API changes since v0.1.0"), none.out.join("\n"));
});

test("version writes the version, the CHANGELOG and a migration guide for breaking changes", async () => {
  writeFileSync(join(root, "sdk", "index.ts"), definition().replace(PET, PET.replace(", tag: t.optional(t.string())", "")));
  const tooSmall = await sdkloom("version", "--bump", "patch");
  const result = await sdkloom("version", "--date", "2026-12-05");

  assert.equal(tooSmall.code, 1);
  assert.match(tooSmall.err.join("\n"), /the API changes need a major release; --bump patch would hide them/);
  assert.equal(result.code, 0, result.err.join("\n"));
  assert.ok(result.out.includes("version 0.1.0 → 0.2.0. Next: commit, then tag v0.2.0"), result.out.join("\n"));
  assert.match(readFileSync(join(root, "sdkloom.config.ts"), "utf8"), /version: "0\.2\.0"/);
  assert.match(readFileSync(join(root, "CHANGELOG.md"), "utf8"), /^# Changelog\n\n## 0\.2\.0 — 2026-12-05\n\n### Breaking\n\n- `types\.Pet\.tag`: field tag was removed \(all languages\)\n/);
  assert.match(readFileSync(join(root, "migrations", "0.2.0.md"), "utf8"), /^# Migrating to 0\.2\.0\n\n1 breaking change\.\n\n## `types\.Pet\.tag`/);
  assert.match(readFileSync(join(root, "generated", "typescript", "package.json"), "utf8"), /"version": "0\.2\.0"/);
  assert.equal(JSON.parse(readFileSync(join(root, "api.json"), "utf8")).types[1].type.fields.length, 2);
  assert.ok(existsSync(join(root, "sdkloom.lock.json")));
});

test("verify runs every release check and fails while the released API changed without a new version", async () => {
  git("add", "-A");
  git("commit", "-q", "-m", "release: v0.2.0");
  git("tag", "v0.2.0");
  const clean = await sdkloom("verify");
  const released = definition();
  writeFileSync(join(root, "sdk", "index.ts"), released.replace('doc: "Returns one pet."', 'doc: "Returns one pet.", deprecated: "Use findPet."'));
  const changed = await sdkloom("verify");
  writeFileSync(join(root, "sdk", "index.ts"), released);

  assert.equal(clean.code, 0, [...clean.out, ...clean.err].join("\n"));
  assert.deepEqual(clean.out.slice(-6), ["", "✓ build --check", "✓ test", "✓ version", "✓ publish --dry-run", "verify passed"]);
  assert.equal(changed.code, 1);
  assert.ok(changed.out.includes("✗ version"), changed.out.join("\n"));
  assert.match(changed.err.join("\n"), /the API changed since v0\.2\.0 \(1 change\); run sdkloom version before releasing/);
});

test("diff --behavior runs the released scenarios and tests against the SDK built now", async () => {
  const definitionPath = join(root, "sdk", "index.ts");
  const released = readFileSync(definitionPath, "utf8");
  const same = await sdkloom("diff", "--behavior", "--against", "v0.2.0");
  writeFileSync(definitionPath, released.replace("`Bearer ${ctx.config.apiKey}`", "`Token ${ctx.config.apiKey}`"));
  const broken = await sdkloom("diff", "--behavior", "--against", "v0.2.0");
  writeFileSync(definitionPath, released);

  assert.equal(same.code, 0, [...same.out, ...same.err].join("\n"));
  assert.ok(same.out.includes("running 1 scenario file and 1 test file from v0.2.0 against the SDK built now"), same.out.join("\n"));
  assert.ok(same.out.includes("the SDK still passes the scenarios and tests of v0.2.0"), same.out.join("\n"));
  assert.equal(broken.code, 1);
  assert.ok(broken.out.includes("no API changes since v0.2.0"), broken.out.join("\n"));
  assert.ok(broken.out.includes("behavioural break: the SDK fails scenarios or tests of v0.2.0; that needs a major release"), broken.out.join("\n"));
  assert.equal(existsSync(join(root, ".sdkloom-previous-tests")), false);
});

test("diff fails clearly without a baseline", async () => {
  const result = await sdkloom("diff", "--against", "v9.9.9");

  assert.equal(result.code, 1);
  assert.match(result.err.join("\n"), /no api\.json at v9\.9\.9; build and commit it first, or pass --against <ref>/);
});

// The project is at v0.2.0 here, whose Pet has an id and a name only (see the version test above).
const RELEASED_PET = 'const Pet = model("Pet", { id: t.string({ doc: "Pet id." }), name: t.string() }, { doc: "A pet." });';
const withoutName = (text: string): string => text.replace(RELEASED_PET, RELEASED_PET.replace(", name: t.string()", ""));
const withAge = (text: string): string => text.replace(RELEASED_PET, RELEASED_PET.replace("name: t.string()", "name: t.string(), age: t.optional(t.int())"));

test("diff --fail-on exits 1 when the release needed is that bump or larger", async () => {
  const released = definition();
  writeFileSync(join(root, "sdk", "index.ts"), withoutName(released));
  const major = await sdkloom("diff", "--against", "v0.2.0", "--fail-on", "major");
  const tooStrict = await sdkloom("diff", "--against", "v0.2.0", "--fail-on", "minor");
  writeFileSync(join(root, "sdk", "index.ts"), withAge(released));
  const minor = await sdkloom("diff", "--against", "v0.2.0", "--fail-on", "minor");
  const allowed = await sdkloom("diff", "--against", "v0.2.0", "--fail-on", "major");
  writeFileSync(join(root, "sdk", "index.ts"), released);
  const none = await sdkloom("diff", "--against", "v0.2.0", "--fail-on", "patch");
  const invalid = await sdkloom("diff", "--fail-on", "tiny");

  assert.deepEqual([major.code, tooStrict.code, minor.code, allowed.code, none.code], [1, 1, 1, 0, 0]);
  assert.match(major.err.join("\n"), /the API changes need a major release; --fail-on major/);
  assert.match(minor.err.join("\n"), /the API changes need a minor release; --fail-on minor/);
  assert.equal(none.err.join("\n"), "");
  assert.equal(invalid.code, 2);
  assert.match(invalid.err.join("\n"), /--fail-on must be major, minor or patch, not tiny/);
});

test("diff --json prints one JSON document with the changes, the bump and the next version", async () => {
  const released = definition();
  writeFileSync(join(root, "sdk", "index.ts"), withoutName(released));
  const result = await sdkloom("diff", "--against", "v0.2.0", "--json", "--fail-on", "major");
  writeFileSync(join(root, "sdk", "index.ts"), released);

  assert.equal(result.code, 1);
  // stdout is the document alone; the reason for the exit code goes to stderr.
  assert.match(result.err.join("\n"), /the API changes need a major release; --fail-on major/);
  const report = JSON.parse(result.out.join("\n")) as Record<string, unknown>;
  assert.deepEqual(Object.keys(report), ["baseline", "version", "bump", "nextVersion", "bumpByLanguage", "changes"]);
  assert.equal(report.baseline, "v0.2.0");
  assert.equal(report.bump, "major");
  assert.equal(report.nextVersion, "0.3.0");
  assert.deepEqual(report.bumpByLanguage, { typescript: "major" });
  const changes = report.changes as { rule: string; path: string; message: string; bump: Record<string, string> }[];
  assert.deepEqual(changes.map((change) => [change.rule, change.path, change.bump.rust]), [["FIELD-REMOVED", "types.Pet.name", "major"]]);
  assert.match(changes[0]?.message ?? "", /field name was removed/);
});

test("diff --sarif prints a SARIF 2.1.0 log that code scanning can read", async () => {
  const released = definition();
  writeFileSync(join(root, "sdk", "index.ts"), withAge(released));
  const result = await sdkloom("diff", "--against", "v0.2.0", "--sarif");
  writeFileSync(join(root, "sdk", "index.ts"), released);

  assert.equal(result.code, 0, result.err.join("\n"));
  interface Sarif {
    readonly version: string;
    readonly runs: { readonly tool: { readonly driver: { readonly name: string; readonly rules: { readonly id: string; readonly shortDescription: { readonly text: string } }[] } }; readonly results: Result[] }[];
  }
  interface Result {
    readonly ruleId: string;
    readonly level: string;
    readonly message: { readonly text: string };
    readonly locations: { readonly logicalLocations: { readonly fullyQualifiedName: string }[] }[];
  }
  const log = JSON.parse(result.out.join("\n")) as Sarif;
  assert.equal(log.version, "2.1.0");
  const [run] = log.runs;
  assert.equal(run?.tool.driver.name, "sdkloom");
  assert.deepEqual(run?.tool.driver.rules, [{ id: "FIELD-ADDED", shortDescription: { text: "Field added" } }]);
  assert.equal(run?.results.length, 1);
  assert.equal(run?.results[0]?.ruleId, "FIELD-ADDED");
  assert.equal(run?.results[0]?.level, "warning");
  assert.match(run?.results[0]?.message.text ?? "", /types\.Pet\.age: field age was added \(optional\) \[minor\]/);
  assert.equal(run?.results[0]?.locations[0]?.logicalLocations[0]?.fullyQualifiedName, "types.Pet.age");
});

test("diff --baseline compares with an api.json file instead of a git ref", async () => {
  const released = definition();
  const saved = readFileSync(join(root, "api.json"), "utf8");
  mkdirSync(join(root, "baselines"), { recursive: true });
  writeFileSync(join(root, "baselines", "v0.1.0.json"), saved);
  const same = await sdkloom("diff", "--baseline", "baselines/v0.1.0.json");
  writeFileSync(join(root, "sdk", "index.ts"), withoutName(released));
  const changed = await sdkloom("diff", "--baseline", "baselines/v0.1.0.json", "--json");
  writeFileSync(join(root, "sdk", "index.ts"), released);
  const missing = await sdkloom("diff", "--baseline", "baselines/nope.json");
  const both = await sdkloom("diff", "--baseline", "baselines/v0.1.0.json", "--against", "v0.2.0");

  assert.equal(same.code, 0, same.err.join("\n"));
  assert.ok(same.out.includes("no API changes since baselines/v0.1.0.json"), same.out.join("\n"));
  assert.equal(changed.code, 0);
  assert.equal(JSON.parse(changed.out.join("\n")).baseline, "baselines/v0.1.0.json");
  assert.equal(missing.code, 1);
  assert.match(missing.err.join("\n"), /baselines\/nope\.json: file not found/);
  assert.equal(both.code, 2);
  assert.match(both.err.join("\n"), /--baseline and --against name the same comparison; pass one/);
});

test("diff --json --behavior keeps progress on stderr and reports a behavioural break as a failure", async () => {
  const definitionPath = join(root, "sdk", "index.ts");
  const released = readFileSync(definitionPath, "utf8");
  writeFileSync(definitionPath, released.replace("`Bearer ${ctx.config.apiKey}`", "`Token ${ctx.config.apiKey}`"));
  const result = await sdkloom("diff", "--behavior", "--against", "v0.2.0", "--json", "--fail-on", "major");
  writeFileSync(definitionPath, released);

  assert.equal(result.code, 1);
  assert.deepEqual(Object.keys(JSON.parse(result.out.join("\n"))), ["baseline", "version", "bump", "nextVersion", "bumpByLanguage", "behavior", "changes"]);
  assert.equal(JSON.parse(result.out.join("\n")).behavior, "failed");
  assert.match(result.err.join("\n"), /behavioural break/);
});
