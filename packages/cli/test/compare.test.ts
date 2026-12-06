// sdkloom compare <language> <path>: an old SDK's public methods against the generated SDK.
// Imported by: node --test (npm test). Old SDKs are tiny snippets written to temp directories; the end-to-end check
// compares examples/payments' generated code with itself.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { buildInMemory, writeBuild } from "../src/build.ts";
import { loadProject } from "../src/project.ts";
import { run } from "../src/run.ts";

// Projects live under <repo>/.tmp so that "@sdkloom/core" resolves through the workspace.
const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const scratch = mkdtempSync(join(REPO, ".tmp", "compare-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

interface Outcome {
  readonly code: number;
  readonly out: string[];
  readonly err: string[];
}

async function sdkloomIn(cwd: string, ...argv: string[]): Promise<Outcome> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, { cwd, out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out, err };
}

function write(root: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

let counter = 0;
function freshDir(): string {
  counter += 1;
  const dir = join(scratch, `d${counter}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** The petstore sample with every language: operations getPet, listPets and createPet. */
async function petstoreProject(): Promise<string> {
  const root = freshDir();
  assert.equal((await sdkloomIn(root, "init", "--targets", "typescript,python,java,go,rust,csharp", "--empty")).code, 0);
  return root;
}

const THREE = { getPet: "get_pet", listPets: "list_pets", createPet: "create_pet" };

interface OldSdk {
  readonly language: string;
  readonly file: string;
  /** The old SDK's source with the three petstore operations and, when `extra`, a fourth that the new SDK lacks. */
  readonly source: (extra: boolean) => string;
}

const OLD_SDKS: readonly OldSdk[] = [
  {
    language: "typescript",
    file: "src/client.ts",
    source: (extra) => `export class Client {\n  getPet(id: string) {}\n  listPets(limit?: number) {}\n  createPet(body: object) {}\n${extra ? "  deletePet(id: string) {}\n" : ""}}\n`,
  },
  {
    language: "python",
    file: "oldsdk/client.py",
    source: (extra) => `class Client:\n    def ${THREE.getPet}(self, id): ...\n    def ${THREE.listPets}(self, limit=None): ...\n    def ${THREE.createPet}(self, body): ...\n${extra ? "    def delete_pet(self, id): ...\n" : ""}`,
  },
  {
    language: "java",
    file: "src/main/java/old/Client.java",
    source: (extra) => `package old;\npublic class Client {\n  public Pet getPet(String id) { return null; }\n  public java.util.List<Pet> listPets(Integer limit) { return null; }\n  public Pet createPet(NewPet body) { return null; }\n${extra ? "  public void deletePet(String id) {}\n" : ""}}\n`,
  },
  {
    language: "go",
    file: "client.go",
    source: (extra) =>
      `package old\n\nfunc (c *Client) GetPet(ctx context.Context, id string) (*Pet, error) { return nil, nil }\nfunc (c *Client) ListPets(ctx context.Context, limit int) ([]Pet, error) { return nil, nil }\nfunc (c *Client) CreatePet(ctx context.Context, body NewPet) (*Pet, error) { return nil, nil }\n${extra ? "func (c *Client) DeletePet(ctx context.Context, id string) error { return nil }\n" : ""}`,
  },
  {
    language: "rust",
    file: "src/lib.rs",
    source: (extra) => `pub struct Client;\nimpl Client {\n  pub fn get_pet(&self, id: &str) {}\n  pub fn list_pets(&self, limit: u32) {}\n  pub fn create_pet(&self, body: NewPet) {}\n${extra ? "  pub fn delete_pet(&self, id: &str) {}\n" : ""}}\n`,
  },
  {
    language: "csharp",
    file: "Client.cs",
    source: (extra) => `namespace Old { public class Client {\n  public Task<Pet> GetPetAsync(string id) => null;\n  public Task<List<Pet>> ListPetsAsync(int limit) => null;\n  public Task<Pet> CreatePetAsync(NewPet body) => null;\n${extra ? "  public Task DeletePetAsync(string id) => null;\n" : ""}} }\n`,
  },
];

test("compare reports a method only the old SDK has, in every language, and exits 0 unless --strict", async () => {
  const project = await petstoreProject();

  for (const sdk of OLD_SDKS) {
    const old = freshDir();
    write(old, { [sdk.file]: sdk.source(true) });

    const result = await sdkloomIn(project, "compare", sdk.language, old);
    const text = result.out.join("\n");

    assert.equal(result.code, 0, `${sdk.language}: ${result.err.join("\n")}${text}`);
    assert.match(text, /only in the old SDK \(would break users\): 1\n.*[dD]elete_?[pP]et/, `${sdk.language}\n${text}`);
    assert.match(text, /matched: 3/, `${sdk.language}\n${text}`);

    const strict = await sdkloomIn(project, "compare", sdk.language, old, "--strict");
    assert.equal(strict.code, 1, sdk.language);
  }
});

test("compare --strict passes when the old SDK's methods all exist in the new one", async () => {
  const project = await petstoreProject();

  for (const sdk of OLD_SDKS) {
    const old = freshDir();
    write(old, { [sdk.file]: sdk.source(false) });

    const result = await sdkloomIn(project, "compare", sdk.language, old, "--strict");

    assert.equal(result.code, 0, `${sdk.language}: ${result.out.join("\n")}`);
    assert.match(result.out.join("\n"), /no methods of the old SDK are missing/, sdk.language);
  }
});

test("compare lists a likely rename and exits 1 for it with --strict", async () => {
  const project = await petstoreProject();
  const old = freshDir();
  write(old, { "client.ts": "export class Client { getPets(id: string) {} listPets() {} createPet(b: object) {} }" });

  const result = await sdkloomIn(project, "compare", "typescript", old);
  const text = result.out.join("\n");

  assert.match(text, /possible renames \(old -> new\): 1\n.*getPets.* -> .*getPet/);
  assert.equal((await sdkloomIn(project, "compare", "typescript", old, "--strict")).code, 1);
});

test("compare reads a single file as the old SDK and ignores tests and node_modules", async () => {
  const project = await petstoreProject();
  const old = freshDir();
  write(old, {
    "client.ts": "export class Client { getPet(id: string) {} }",
    "node_modules/dep/index.ts": "export class Dep { hidden() {} }",
    "test/client.test.ts": "export class T { hiddenToo() {} }",
  });

  const whole = await sdkloomIn(project, "compare", "typescript", old);
  const single = await sdkloomIn(project, "compare", "typescript", join(old, "client.ts"));

  assert.doesNotMatch(whole.out.join("\n"), /hidden/);
  assert.match(single.out.join("\n"), /old SDK .*\(1 public method\)/);
});

test("compare explains bad input", async () => {
  const project = await petstoreProject();
  const old = freshDir();

  assert.equal((await sdkloomIn(project, "compare")).code, 2);
  assert.equal((await sdkloomIn(project, "compare", "typescript")).code, 2);
  const unknown = await sdkloomIn(project, "compare", "cobol", old);
  assert.equal(unknown.code, 2);
  assert.match(unknown.err[0] ?? "", /unknown language "cobol"; use one of: typescript, python, java, go, rust, csharp/);
  const missing = await sdkloomIn(project, "compare", "typescript", join(old, "nope"));
  assert.equal(missing.code, 1);
  assert.match(missing.err[0] ?? "", /nope: no such file or directory/);
  const empty = await sdkloomIn(project, "compare", "typescript", old);
  assert.equal(empty.code, 1);
  assert.match(empty.err[0] ?? "", /no public methods found in .*as typescript/);
  const notConfigured = freshDir();
  assert.equal((await sdkloomIn(notConfigured, "init")).code, 0);
  const noTarget = await sdkloomIn(notConfigured, "compare", "go", old);
  assert.equal(noTarget.code, 1);
  assert.match(noTarget.err[0] ?? "", /no go target in sdkloom\.config\.ts/);
  const noProject = await sdkloomIn(freshDir(), "compare", "go", old);
  assert.equal(noProject.code, 1);
});

const LEGACY: Readonly<Record<string, readonly [string, string]>> = {
  typescript: ["legacy.ts", "export class Legacy { legacyCharge(a: number) {} }"],
  python: ["legacy.py", "class Legacy:\n    def legacy_charge(self, a): ...\n"],
  java: ["Legacy.java", "public class Legacy { public void legacyCharge(int a) {} }"],
  go: ["legacy.go", "package x\nfunc (l *Legacy) LegacyCharge(a int) {}\n"],
  rust: ["legacy.rs", "pub struct Legacy;\nimpl Legacy { pub fn legacy_charge(&self, a: u32) {} }\n"],
  csharp: ["Legacy.cs", "public class Legacy { public void LegacyCharge(int a) { } }"],
};

test("end to end: examples/payments compared with its own generated code has no missing method, and finds an extra one", async () => {
  const example = join(REPO, "examples", "payments");
  const built = freshDir();
  writeBuild(built, buildInMemory(await loadProject(example)));

  for (const language of ["typescript", "python", "java", "go", "rust", "csharp"]) {
    const generated = join(built, "generated", language);

    const same = await sdkloomIn(example, "compare", language, generated, "--strict");
    const text = same.out.join("\n");
    assert.equal(same.code, 0, `${language}\n${same.err.join("\n")}${text}`);
    assert.match(text, /no methods of the old SDK are missing/, language);
    assert.match(text, /matched: ([2-9]\d|\d{3,})/, `${language} should match many methods\n${text}`);
    assert.match(text, /only in the new SDK: 0/, language);
    assert.match(text, /parameter count differs: 0/, language);

    const [file, source] = LEGACY[language] ?? ["", ""];
    const legacy = freshDir();
    writeFileSync(join(legacy, file), source);
    const extra = await sdkloomIn(example, "compare", language, legacy);
    assert.match(extra.out.join("\n"), /legacy_?[cC]harge/i, language);
  }
});
