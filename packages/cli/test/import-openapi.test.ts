// sdkloom import openapi validates the definition it wrote, so a broken import is reported here, not at the next build.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/run.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const roots: string[] = [];
after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

function project(): string {
  const root = mkdtempSync(join(REPO, ".tmp", "import-"));
  roots.push(root);
  return root;
}

async function sdkloom(root: string, ...argv: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, { cwd: root, out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out, err };
}

const document = (path: string): unknown => ({
  openapi: "3.0.3",
  info: { title: "import test", version: "1.0.0" },
  servers: [{ url: "/api/v3" }],
  paths: {
    [path]: {
      get: {
        operationId: "getThing",
        responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { id: { type: "string" } } } } } } },
      },
    },
  },
});

test("a relative server URL imports, builds and keeps a placeholder host", async () => {
  const root = project();
  assert.equal((await sdkloom(root, "init", "--targets", "typescript", "--empty")).code, 0);
  writeFileSync(join(root, "openapi.json"), JSON.stringify(document("/things")));

  const imported = await sdkloom(root, "import", "openapi", "openapi.json");

  assert.equal(imported.code, 0, imported.err.join("\n"));
  assert.ok(imported.out.some((line) => /server production is relative/.test(line)), imported.out.join("\n"));
  assert.match(readFileSync(join(root, "sdk", "index.ts"), "utf8"), /production: "https:\/\/api\.example\.com\/api\/v3"/);
});

test("an imported definition that cannot build exits 1 and says why", async () => {
  const root = project();
  assert.equal((await sdkloom(root, "init", "--targets", "typescript", "--empty")).code, 0);
  const spec = {
    openapi: "3.0.3",
    info: { title: "bad path", version: "1.0.0" },
    servers: [{ url: "https://api.test" }],
    paths: {
      // A path without its leading slash: the importer passes it on, and the IR refuses it.
      things: {
        get: {
          operationId: "getThing",
          responses: { "200": { description: "ok" } },
        },
      },
    },
  };
  writeFileSync(join(root, "bad.json"), JSON.stringify(spec));

  const imported = await sdkloom(root, "import", "openapi", "bad.json");

  assert.equal(imported.code, 1);
  assert.ok(imported.err.some((line) => /the imported definition does not build/.test(line)), imported.err.join("\n"));
  assert.ok(imported.out.some((line) => /wrote sdk[\\/]index\.ts/.test(line)), imported.out.join("\n"));
});

test("warnings are summarized by kind with counts instead of one line each", async () => {
  const root = project();
  assert.equal((await sdkloom(root, "init", "--targets", "typescript", "--empty")).code, 0);
  const cookie = (name: string): unknown => ({ name, in: "cookie", schema: { type: "string" } });
  const paths = Object.fromEntries(
    Array.from({ length: 5 }, (_, index) => [`/things${index}`, { get: { operationId: `getThing${index}`, parameters: [cookie("a"), cookie("b")], responses: { "200": { description: "ok" } } } }]),
  );
  writeFileSync(join(root, "openapi.json"), JSON.stringify({ openapi: "3.0.3", info: { title: "many", version: "1" }, servers: [{ url: "https://api.test" }], paths }));

  const imported = await sdkloom(root, "import", "openapi", "openapi.json");
  const strict = await sdkloom(root, "import", "openapi", "openapi.json", "--strict", "--force");

  assert.equal(imported.code, 0, imported.err.join("\n"));
  assert.equal(imported.out.filter((line) => /warning:/.test(line)).length, 1, imported.out.join("\n"));
  assert.ok(imported.out.some((line) => /\(and 9 more cookie-parameter\)/.test(line)), imported.out.join("\n"));
  assert.ok(imported.out.some((line) => /10 warnings of 1 kinds/.test(line)));
  assert.equal(strict.code, 1);
  assert.equal(strict.err.filter((line) => /cookie-parameter/.test(line)).length, 1, strict.err.join("\n"));
  assert.match(strict.err.join("\n"), /--strict: 10 constructs could not be carried over exactly/);
});
