// End-to-end for the Python target: an author adds targets.python, writes native middleware and Python tests.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { run } from "../src/run.ts";
import { cells, failedIn, passedIn } from "./matrix.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const root = mkdtempSync(join(REPO, ".tmp", "python-"));
after(() => rmSync(root, { recursive: true, force: true }));

async function sdkloom(...argv: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, { cwd: root, out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out, err };
}

function write(path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

function edit(path: string, change: (text: string) => string): () => void {
  const file = join(root, path);
  const original = readFileSync(file, "utf8");
  writeFileSync(file, change(original));
  return () => writeFileSync(file, original);
}

const MIDDLEWARE = [
  "def bearer(request, call_next, ctx):",
  '    return call_next(request.with_header("authorization", "Bearer " + ctx.config["api_key"]))',
  "",
].join("\n");

const PYTHON_TEST = [
  "import unittest",
  "",
  "from petstore_sdk import NotFoundError",
  "from petstore_sdk.testing import examples, mock_client",
  "",
  "",
  "class GetPetTest(unittest.TestCase):",
  "    def test_returns_the_pet_and_sends_the_api_key(self):",
  '        client, mock = mock_client(api_key="secret")',
  '        mock.get_pet.returns(examples.Pet(id="p1", name="Rex"))',
  "",
  '        pet = client.get_pet("p1")',
  "",
  '        self.assertEqual(pet.name, "Rex")',
  '        self.assertEqual(mock.get_pet.calls[0].header("authorization"), "Bearer secret")',
  "",
  "    def test_turns_a_404_into_not_found_error(self):",
  "        client, mock = mock_client()",
  '        mock.get_pet.fails(404, {"message": "no such pet"})',
  "",
  "        with self.assertRaises(NotFoundError):",
  '            client.get_pet("missing")',
  "",
].join("\n");

test("setup: an initialised project", async () => {
  assert.equal((await sdkloom("init")).code, 0);
  edit("sdkloom.config.ts", (text) => text.replace('typescript: { package: "petstore-sdk" } }', 'typescript: { package: "petstore-sdk" }, python: { package: "petstore-sdk" } }'));
});

test("without native middleware the Python SDK gets the middleware transpiled from TypeScript", async () => {
  const result = await sdkloom("build");

  assert.equal(result.code, 0, result.err.join("\n"));
  assert.match(readFileSync(join(root, "generated", "python", "petstore_sdk", "middleware.py"), "utf8"), /^def bearer\(req, next, ctx\):$/m);
});

test("a middleware outside the subset fails the build with the rule and the way out", async () => {
  const restore = edit("sdk/index.ts", (text) => text.replace("${ctx.config.apiKey}", "${Date.now()}"));
  const result = await sdkloom("build");
  restore();

  assert.equal(result.code, 1);
  assert.match(result.err.join("\n"), /middleware bearer, line \d+: SL-T010 Date is not available[\s\S]*custom\/python\/middleware\.py/);
});

test("build writes both SDKs and one lock covering them", async () => {
  write("custom/python/middleware.py", MIDDLEWARE);
  const result = await sdkloom("build");

  assert.equal(result.code, 0, result.err.join("\n"));
  assert.match(result.out.join("\n"), /built generated\/typescript \(\d+ files\)/);
  assert.match(result.out.join("\n"), /built generated\/python \(\d+ files\)/);
  assert.ok(existsSync(join(root, "generated", "python", "petstore_sdk", "client.py")));
  const lock = JSON.parse(readFileSync(join(root, "sdkloom.lock.json"), "utf8")) as { targets: Record<string, { profile: string }> };
  assert.deepEqual(Object.keys(lock.targets), ["python", "typescript"]);
  assert.equal(lock.targets["python"]?.profile, "python@>=3.8");
});

test("build --check catches a hand-edited Python file and an edited middleware", async () => {
  assert.deepEqual((await sdkloom("build", "--check")).out, ["build is up to date"]);

  const restoreFile = edit("generated/python/petstore_sdk/client.py", (text) => `${text}# edited by hand\n`);
  const edited = await sdkloom("build", "--check");
  restoreFile();
  assert.ok(edited.out.includes("generated/python: modified: petstore_sdk/client.py"), edited.out.join("\n"));

  const restoreMiddleware = edit("custom/python/middleware.py", (text) => text.replace("Bearer ", "Token "));
  const changed = await sdkloom("build", "--check");
  restoreMiddleware();
  assert.ok(changed.out.includes("sdkloom.lock.json is out of date; run sdkloom build"), changed.out.join("\n"));
});

test("test runs every scenario in both languages and the author's Python tests", async () => {
  write("tests/python/test_pets.py", PYTHON_TEST);
  const result = await sdkloom("test");

  assert.equal(result.code, 0, [...result.out, ...result.err].join("\n"));
  for (const id of ["0001-get-pet", "NewPet", "Pet"]) {
    assert.ok(passedIn(result.out, id, "typescript") && passedIn(result.out, id, "python"), result.out.join("\n"));
  }
  assert.ok(result.out.includes("tests/pets.test.ts → python: 2 of 2 tests transpiled"), result.out.join("\n"));
  assert.ok(result.out.some((line) => /^1 case · \d+ passed · 0 failed · 0 n\/a · \d+ not run$/.test(line)), result.out.join("\n"));
  assert.ok(result.out.some((line) => /^Ran 2 tests/.test(line)), result.out.join("\n"));
});

test("a scenario failing only in Python is reported for Python", async () => {
  const restore = edit("custom/python/middleware.py", (text) => text.replace("Bearer ", "Token "));
  const result = await sdkloom("test");
  restore();

  assert.equal(result.code, 1);
  assert.ok(passedIn(result.out, "0001-get-pet", "typescript") && failedIn(result.out, "0001-get-pet", "python"), result.out.join("\n"));
  assert.ok(result.out.some((line) => /^python@[\d.]+ 0001-get-pet: request: expected header authorization: Bearer test, got Token test$/.test(line)), result.out.join("\n"));
});

test("failing Python tests fail the run", async () => {
  write("tests/python/test_broken.py", "import unittest\n\n\nclass Broken(unittest.TestCase):\n    def test_fails(self):\n        self.assertEqual(1, 2)\n");
  const result = await sdkloom("test");
  rmSync(join(root, "tests", "python", "test_broken.py"));

  assert.equal(result.code, 1);
  assert.ok(result.out.some((line) => /^FAILED \(failures=1\)/.test(line)), result.out.join("\n"));
});

test("async: true on the Python target adds the async client and runs every scenario through it too", async () => {
  const restore = edit("sdkloom.config.ts", (text) => text.replace('python: { package: "petstore-sdk" }', 'python: { package: "petstore-sdk", async: true }'));
  const built = await sdkloom("build");
  const result = await sdkloom("test");
  const lock = JSON.parse(readFileSync(join(root, "sdkloom.lock.json"), "utf8")) as { targets: Record<string, { blocks: Record<string, unknown> | { id: string }[] }> };
  restore();

  assert.equal(built.code, 0, built.err.join("\n"));
  assert.ok(existsSync(join(root, "generated", "python", "petstore_sdk", "_runtime", "aio.py")));
  assert.match(readFileSync(join(root, "generated", "python", "petstore_sdk", "client.py"), "utf8"), /^class AsyncPetstoreClient:$/m);
  assert.ok(JSON.stringify(lock.targets["python"]).includes("aio.executor"));
  const columns = [...cells(result.out, "0001-get-pet")];
  assert.ok(columns.some(([label, cell]) => /^python@[\d.]+\+async$/.test(label) && cell === "✓"), result.out.join("\n"));
  assert.ok(columns.some(([label, cell]) => /^python@[\d.]+$/.test(label) && cell === "✓"), result.out.join("\n"));
  assert.equal(result.code, 0, [...result.out, ...result.err].join("\n"));
});

test("without async the Python SDK has no async runtime, and a variant cannot have it", async () => {
  const rebuilt = await sdkloom("build");
  const restore = edit("sdkloom.config.ts", (text) => text.replace('python: { package: "petstore-sdk" }', 'python: { package: "petstore-sdk", variants: { py27: { async: true } } }'));
  const refused = await sdkloom("build");
  restore();

  assert.equal(rebuilt.code, 0, rebuilt.err.join("\n"));
  assert.ok(!existsSync(join(root, "generated", "python", "petstore_sdk", "_runtime", "aio.py")));
  assert.equal(refused.code, 1);
  assert.match(refused.err.join("\n"), /targets\.python\.variants\.py27\.async: a Python variant has no async client/);
});
