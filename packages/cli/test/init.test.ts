// sdkloom init: the default sample, --targets (every language and a publish block) and --empty.
// Imported by: node --test (npm test). No data schema beyond the files init writes into a temp directory.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/run.ts";

// Projects live under <repo>/.tmp so that "@sdkloom/core" resolves through the workspace.
const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const scratch = mkdtempSync(join(REPO, ".tmp", "init-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

let counter = 0;

async function sdkloomIn(root: string, ...argv: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, { cwd: root, out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out, err };
}

function freshDir(): string {
  counter += 1;
  const dir = join(scratch, `p${counter}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

const ALL = "typescript,python,java,go,rust,csharp";

test("init without flags keeps the TypeScript-only sample", async () => {
  const root = freshDir();
  const result = await sdkloomIn(root, "init");

  assert.equal(result.code, 0, result.err.join("\n"));
  const config = readFileSync(join(root, "sdkloom.config.ts"), "utf8");
  assert.match(config, /targets: \{ typescript: \{ package: "petstore-sdk" \} \}/);
  assert.doesNotMatch(config, /publish/);
  assert.ok(existsSync(join(root, "scenarios/0001-get-pet.json")));
  assert.ok(existsSync(join(root, "tests/pets.test.ts")));
});

test("init --targets writes exactly those targets with placeholder names and a publish block", async () => {
  const root = freshDir();
  const result = await sdkloomIn(root, "init", "--targets", ALL);

  assert.equal(result.code, 0, result.err.join("\n"));
  const config = readFileSync(join(root, "sdkloom.config.ts"), "utf8");
  for (const line of [
    'typescript: { package: "@acme/petstore" }',
    'python: { package: "petstore-sdk", module: "petstore" }',
    'java: { package: "com.example.petstore", groupId: "com.example", artifactId: "petstore" }',
    'go: { module: "example.com/petstore" }',
    'rust: { crate: "petstore-sdk" }',
    'csharp: { package: "Example.Petstore" }',
    "publish: {",
    'license: "',
    'homepage: "',
    'repository: "',
    'authors: ["',
  ]) {
    assert.ok(config.includes(line), `missing ${line} in\n${config}`);
  }
  assert.match(result.out.join("\n"), /targets: typescript, python, java, go, rust, csharp/);
});

test("init --targets keeps the order given and lists only those targets", async () => {
  const root = freshDir();
  const result = await sdkloomIn(root, "init", "--targets", " go , rust,go");

  assert.equal(result.code, 0, result.err.join("\n"));
  const config = readFileSync(join(root, "sdkloom.config.ts"), "utf8");
  assert.ok(config.indexOf("go:") < config.indexOf("rust:"));
  assert.doesNotMatch(config, /typescript:|python:|java:|csharp:/);
  assert.equal(config.match(/go: \{/g)?.length, 1);
});

test("init --targets rejects unknown names and writes nothing", async () => {
  const root = freshDir();
  const result = await sdkloomIn(root, "init", "--targets", "typescript,cobol,ruby");

  assert.equal(result.code, 2);
  assert.match(result.err.join("\n"), /unknown targets: cobol, ruby; valid targets: typescript, python, java, go, rust, csharp/);
  assert.equal(existsSync(join(root, "sdkloom.config.ts")), false);
});

test("init --targets rejects an empty list", async () => {
  const result = await sdkloomIn(freshDir(), "init", "--targets", " , ");

  assert.equal(result.code, 2);
  assert.match(result.err.join("\n"), /--targets needs at least one of: typescript, python, java, go, rust, csharp/);
});

test("init --empty writes the definition and config only", async () => {
  const root = freshDir();
  const result = await sdkloomIn(root, "init", "--empty");

  assert.equal(result.code, 0, result.err.join("\n"));
  assert.ok(existsSync(join(root, "sdkloom.config.ts")));
  assert.ok(existsSync(join(root, "sdk/index.ts")));
  assert.equal(existsSync(join(root, "scenarios")), false);
  assert.equal(existsSync(join(root, "tests")), false);
  assert.doesNotMatch(result.out.join("\n"), /scenarios|tests\//);
});

test("init --empty does not refuse a directory that already has the sample's scenario or test", async () => {
  const root = freshDir();
  mkdirSync(join(root, "tests"), { recursive: true });
  writeFileSync(join(root, "tests", "pets.test.ts"), "// mine\n");
  await sdkloomIn(root, "init", "--empty");

  assert.equal(existsSync(join(root, "sdkloom.config.ts")), true);
});

test("init --targets with every language builds", async () => {
  const root = freshDir();
  assert.equal((await sdkloomIn(root, "init", "--targets", ALL, "--empty")).code, 0);

  const built = await sdkloomIn(root, "build");

  assert.equal(built.code, 0, built.err.join("\n"));
  const output = built.out.join("\n");
  for (const language of ["typescript", "python", "java", "go", "rust", "csharp"]) assert.match(output, new RegExp(`built generated/${language} `));
});

test("init --targets typescript keeps the sample's scenario and test passing", async () => {
  const root = freshDir();
  assert.equal((await sdkloomIn(root, "init", "--targets", "typescript")).code, 0);

  const tested = await sdkloomIn(root, "test");

  assert.equal(tested.code, 0, tested.err.join("\n") + tested.out.join("\n"));
  assert.match(tested.out.join("\n"), /0001-get-pet/);
});

test("init still refuses to overwrite a project", async () => {
  const root = freshDir();
  await sdkloomIn(root, "init", "--empty");
  const again = await sdkloomIn(root, "init", "--targets", "go");

  assert.equal(again.code, 1);
  assert.match(again.err.join("\n"), /already contains sdkloom\.config\.ts/);
});

const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/;

function assertSecurityPolicy(root: string): void {
  const text = readFileSync(join(root, "SECURITY.md"), "utf8");
  assert.match(text, /^# Security Policy for petstore/m);
  assert.match(text, /github\.com\/example\/petstore\/security\/advisories\/new/);
  assert.match(text, /Report a vulnerability/);
  assert.match(text, /\| Version \| Supported \|/);
  assert.doesNotMatch(text, EMAIL, "the template must not contain an email address");
}

test("init writes a SECURITY.md template with the project name, private reporting and a versions table", async () => {
  const root = freshDir();
  const result = await sdkloomIn(root, "init");

  assert.equal(result.code, 0, result.err.join("\n"));
  assertSecurityPolicy(root);
  assert.match(result.out.join("\n"), /SECURITY\.md/);
});

test("init --targets and --empty write SECURITY.md too", async () => {
  const withTargets = freshDir();
  assert.equal((await sdkloomIn(withTargets, "init", "--targets", "go,rust")).code, 0);
  assertSecurityPolicy(withTargets);

  const empty = freshDir();
  assert.equal((await sdkloomIn(empty, "init", "--empty")).code, 0);
  assertSecurityPolicy(empty);
});

test("init keeps a SECURITY.md the project already has", async () => {
  const root = freshDir();
  writeFileSync(join(root, "SECURITY.md"), "# mine\n");
  const result = await sdkloomIn(root, "init");

  assert.equal(result.code, 0, result.err.join("\n"));
  assert.equal(readFileSync(join(root, "SECURITY.md"), "utf8"), "# mine\n");
  assert.ok(existsSync(join(root, "sdkloom.config.ts")));
  assert.match(result.out.join("\n"), /kept your SECURITY\.md/);
});
