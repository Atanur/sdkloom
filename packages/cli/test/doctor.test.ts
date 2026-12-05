// sdkloom doctor and sdkloom variants on a fresh project.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/run.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const root = mkdtempSync(join(REPO, ".tmp", "doctor-"));
after(() => rmSync(root, { recursive: true, force: true }));

async function sdkloom(...argv: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, { cwd: root, out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out, err };
}

test("doctor lists every package, the runtimes for its versions and what is known about them, and never fails", async () => {
  assert.equal((await sdkloom("init")).code, 0);
  const config = join(root, "sdkloom.config.ts");
  writeFileSync(config, readFileSync(config, "utf8").replace('typescript: { package: "petstore-sdk" } }', 'typescript: { package: "petstore-sdk" }, python: { package: "petstore-sdk", variants: { py27: {} } } }'));

  const result = await sdkloom("doctor");

  assert.equal(result.code, 0, result.err.join("\n"));
  const text = result.out.join("\n");
  assert.match(text, /^typescript: petstore-sdk, typescript >=18$/m);
  assert.match(text, /^python-py27: petstore-sdk-py27, python >=2\.7 <3$/m);
  assert.match(text, /^ {4}python-py27@2\.7: /m);
  assert.match(text, /^ {4}ℹ python@2\.7: End of life: "Support officially stopped January 1 2020"\..*\(https:\/\/peps\.python\.org\/pep-0373\/\)$/m);
  assert.match(text, /^ {4}typescript: web-standard APIs only/m);
  assert.equal(result.out.at(-1), "doctor only informs; nothing here fails a build or a test");
});

test("variants lists a language's kit lines and how to add one", async () => {
  const java = await sdkloom("variants", "java");

  assert.equal(java.code, 0);
  assert.deepEqual(java.out, [
    "java:",
    "  default   >=11, tested on 11, 21  release=11, transport=JdkTransport",
    "  jdk8      >=8 <11, tested on 8  release=8, transport=UrlConnectionTransport",
    "Add one to sdkloom.config.ts: targets.java.variants: { jdk8: {} }",
  ]);
  assert.ok((await sdkloom("variants", "typescript")).out.includes("  no variants"));

  const unknown = await sdkloom("variants", "cobol");
  assert.equal(unknown.code, 1);
  assert.deepEqual(unknown.err, ["name a language: typescript, python, java, go, rust, csharp"]);
});
