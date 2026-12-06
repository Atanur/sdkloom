// `sdkloom test --strict` fails when a TypeScript test could not be transpiled for a language, and every skip is listed.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/run.ts";
import { reportSkips } from "../src/transpiled-tests.ts";
import type { SkippedTest } from "../src/io.ts";
import type { Io } from "../src/io.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const root = mkdtempSync(join(REPO, ".tmp", "transpiled-"));
after(() => rmSync(root, { recursive: true, force: true }));

async function sdkloom(...argv: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, { cwd: root, out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out, err };
}

function collector(): { readonly io: Io; readonly out: string[]; readonly err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { cwd: root, out: (line) => out.push(line), err: (line) => err.push(line) }, out, err };
}

test("reportSkips groups the tests by language and only fails under --strict", () => {
  const first = collector();
  const skips: SkippedTest[] = [
    { language: "python", file: "tests/pets.test.ts", test: "returns a pet", reason: "SL-S002 `if` is not supported in tests" },
    { language: "csharp", file: "tests/pets.test.ts", test: "lists pets", reason: "SL-S002 `if` is not supported in tests" },
    { language: "python", file: "tests/orders.test.ts", reason: "SL-S001 a test needs a string name" },
  ];

  assert.equal(reportSkips([], true, first.io), true);

  assert.equal(reportSkips(skips, false, first.io), true);
  assert.deepEqual(first.out, [
    "3 tests not transpiled (csharp 1, python 2):",
    '  csharp tests/pets.test.ts "lists pets": SL-S002 `if` is not supported in tests',
    "  python tests/orders.test.ts (whole file): SL-S001 a test needs a string name",
    '  python tests/pets.test.ts "returns a pet": SL-S002 `if` is not supported in tests',
  ]);
  assert.deepEqual(first.err, []);

  const second = collector();
  assert.equal(reportSkips(skips, true, second.io), false);
  assert.match(second.err.join("\n"), /3 tests not transpiled; --strict fails on skipped tests/);
});

const UNSUPPORTED_TEST = `

test("only checks the name when it is there", async () => {
  const { client, mock } = mockClient();
  mock.getPet.returns(examples.Pet({ id: "p1", name: "Rex" }));
  const pet = await client.getPet({ id: "p1" });
  if (pet.name === "Rex") {
    assert.equal(pet.name, "Rex");
  }
});
`;

test("a test that uses an unsupported construct is summarized, and --strict fails", async () => {
  assert.equal((await sdkloom("init", "--targets", "typescript,python")).code, 0);
  const file = join(root, "tests", "pets.test.ts");
  writeFileSync(file, `${readFileSync(file, "utf8")}${UNSUPPORTED_TEST}`);

  const loose = await sdkloom("test");
  assert.equal(loose.code, 0, [...loose.out, ...loose.err].join("\n"));
  assert.ok(loose.out.includes("tests/pets.test.ts → python: 2 of 3 tests transpiled"), loose.out.join("\n"));
  assert.ok(loose.out.includes("1 test not transpiled (python 1):"), loose.out.join("\n"));
  assert.ok(
    loose.out.some((line) => line.startsWith('  python tests/pets.test.ts "only checks the name when it is there":') && line.includes("SL-S002")),
    loose.out.join("\n"),
  );
  assert.deepEqual(loose.err, []);

  const strict = await sdkloom("test", "--strict");
  assert.equal(strict.code, 1);
  assert.ok(strict.out.includes("1 test not transpiled (python 1):"), strict.out.join("\n"));
  assert.match(strict.err.join("\n"), /1 test not transpiled; --strict fails on skipped tests/);
});
