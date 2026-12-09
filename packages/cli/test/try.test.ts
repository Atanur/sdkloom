// sdkloom try: an OpenAPI document is imported, built and tested in a temporary workspace; the project it runs in is never touched.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { listFiles } from "../src/io.ts";
import { run } from "../src/run.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
const SCRATCH = join(REPO, ".tmp");
mkdirSync(SCRATCH, { recursive: true });
const roots: string[] = [];
const outsideTemp = mkdtempSync(join(SCRATCH, "try-tmp-"));
const TMP_VARS = ["TMPDIR", "TEMP", "TMP"] as const; // os.tmpdir() reads TMPDIR on POSIX and TEMP/TMP on Windows
const savedTmp = TMP_VARS.map((name) => process.env[name]);

// The command makes its workspace under the system temp directory; point that at a directory the tests can inspect.
TMP_VARS.forEach((name) => Object.assign(process.env, { [name]: outsideTemp }));
after(() => {
  TMP_VARS.forEach((name, index) => {
    const saved = savedTmp[index];
    if (saved === undefined) Reflect.deleteProperty(process.env, name);
    else Object.assign(process.env, { [name]: saved });
  });
  [outsideTemp, ...roots].forEach((root) => rmSync(root, { recursive: true, force: true }));
});

function project(): string {
  const root = mkdtempSync(join(SCRATCH, "try-"));
  roots.push(root);
  return root;
}

async function sdkloom(root: string, ...argv: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, { cwd: root, out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out, err };
}

const ok = (schema: unknown): unknown => ({ "200": { description: "ok", content: { "application/json": { schema } } } });

/** Two operations and one model. */
const PETS = {
  openapi: "3.0.3",
  info: { title: "Pets", version: "1.0.0" },
  servers: [{ url: "https://api.example.com" }],
  paths: {
    "/pets": {
      get: { operationId: "listPets", responses: ok({ type: "array", items: { $ref: "#/components/schemas/Pet" } }) },
      post: {
        operationId: "createPet",
        requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/Pet" } } } },
        responses: ok({ $ref: "#/components/schemas/Pet" }),
      },
    },
  },
  components: { schemas: { Pet: { type: "object", required: ["id"], properties: { id: { type: "string" }, kind: { type: "string", enum: ["cat", "dog"] } } } } },
};

/** Imports fine, but the definition it produces cannot be built. */
const UNBUILDABLE = {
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

/**
 * Builds, but the generated SDK fails its checks: a property named __proto__ does not survive decoding and encoding
 * (written as text: a __proto__ key in an object literal would set the prototype instead of a property).
 * If that is ever supported, any other document the generated SDK cannot round-trip takes its place here.
 */
const FAILING_TARGET = `{
  "openapi": "3.0.3",
  "info": { "title": "proto", "version": "1.0.0" },
  "servers": [{ "url": "https://api.test" }],
  "paths": { "/a": { "get": { "operationId": "getA", "responses": ${JSON.stringify(ok({ $ref: "#/components/schemas/Foo" }))} } } },
  "components": { "schemas": { "Foo": { "type": "object", "properties": { "__proto__": { "type": "string" }, "constructor": { "type": "string" } } } } }
}`;

function write(root: string, name: string, document: unknown): void {
  writeFileSync(join(root, name), typeof document === "string" ? document : JSON.stringify(document));
}

/** Every file below `root` with its content, to compare before and after. */
function snapshot(root: string): Record<string, string> {
  return Object.fromEntries(listFiles(root).map((path) => [path, readFileSync(join(root, path), "utf8")]));
}

const leftovers = (): string[] => readdirSync(outsideTemp).filter((name) => name.startsWith("sdkloom"));

test("a trial leaves the project it ran in exactly as it was", async () => {
  const root = project();
  assert.equal((await sdkloom(root, "init", "--targets", "typescript")).code, 0);
  write(root, "openapi.json", PETS);
  const before = snapshot(root);

  const tried = await sdkloom(root, "try", "openapi.json", "--targets", "typescript");

  assert.equal(tried.code, 0, tried.err.concat(tried.out).join("\n"));
  assert.deepEqual(snapshot(root), before);
  assert.deepEqual(leftovers(), []);
});

test("an empty directory stays empty: nothing is generated beside the OpenAPI file", async () => {
  const root = project();
  write(root, "openapi.json", PETS);

  const tried = await sdkloom(root, "try", "openapi.json", "--targets", "typescript");

  assert.equal(tried.code, 0, tried.err.concat(tried.out).join("\n"));
  assert.deepEqual(Object.keys(snapshot(root)), ["openapi.json"]);
});

test("--json prints the documented report, the same on every run", async () => {
  const root = project();
  write(root, "openapi.json", PETS);

  const first = await sdkloom(root, "try", "openapi.json", "--targets", "typescript", "--json");
  const second = await sdkloom(root, "try", "openapi.json", "--targets", "typescript", "--json");

  assert.equal(first.code, 0, first.err.join("\n"));
  assert.equal(first.out.length, 1, "stdout holds the JSON and nothing else");
  assert.deepEqual(first.out, second.out);
  assert.deepEqual(JSON.parse(first.out[0] as string), {
    schemaVersion: 1,
    command: "try",
    input: "openapi.json",
    ok: true,
    import: { ok: true, counts: { operations: 2, models: 1, otherTypes: 0 }, diagnostics: [] },
    targets: [{ language: "typescript", ok: true, build: { status: "pass", diagnostics: [] }, test: { status: "pass", diagnostics: [] } }],
  });
});

test("the readable report names the import counts and each target's outcome", async () => {
  const root = project();
  write(root, "openapi.json", PETS);

  const tried = await sdkloom(root, "try", "openapi.json", "--targets", "typescript");

  assert.deepEqual(tried.out, [
    "sdkloom try openapi.json",
    "Import: 2 operations, 1 model, 0 other types",
    "typescript: build pass, test pass",
    "Result: ok; nothing in your project was changed",
  ]);
});

test("import warnings are part of the report", async () => {
  const root = project();
  write(root, "openapi.json", { ...PETS, servers: [{ url: "/api/v3" }] });

  const tried = await sdkloom(root, "try", "openapi.json", "--targets", "typescript", "--json");

  const report = JSON.parse(tried.out[0] as string) as { import: { diagnostics: { severity: string; message: string }[] } };
  assert.equal(tried.code, 0, tried.err.join("\n"));
  assert.equal(report.import.diagnostics[0]?.severity, "warning");
  assert.match(report.import.diagnostics[0]?.message ?? "", /server production is relative/);
});

test("a file that is not JSON fails with the reason and skips every target", async () => {
  const root = project();
  write(root, "api.yaml", "openapi: 3.0.3\n");

  const tried = await sdkloom(root, "try", "api.yaml", "--targets", "typescript", "--json");

  const report = JSON.parse(tried.out[0] as string) as { ok: boolean; import: { ok: boolean; counts: unknown; diagnostics: { message: string }[] }; targets: { build: { status: string }; test: { status: string } }[] };
  assert.equal(tried.code, 1);
  assert.equal(report.ok, false);
  assert.equal(report.import.ok, false);
  assert.equal(report.import.counts, null);
  assert.match(report.import.diagnostics[0]?.message ?? "", /could not read api\.yaml as JSON.*YAML is not supported yet/s);
  assert.deepEqual(report.targets.map((target) => [target.build.status, target.test.status]), [["skipped", "skipped"]]);
  assert.deepEqual(leftovers(), []);
});

test("a missing file and a document that is not OpenAPI each fail with an actionable message", async () => {
  const root = project();
  write(root, "other.json", { hello: "world" });

  const missing = await sdkloom(root, "try", "nope.json", "--targets", "typescript");
  const notOpenApi = await sdkloom(root, "try", "other.json", "--targets", "typescript");

  assert.equal(missing.code, 1);
  assert.ok(missing.out.some((line) => /could not read nope\.json as JSON/.test(line)), missing.out.join("\n"));
  assert.equal(notOpenApi.code, 1);
  assert.ok(notOpenApi.out.some((line) => /Import: FAIL/.test(line)), notOpenApi.out.join("\n"));
  assert.ok(notOpenApi.out.some((line) => /error: /.test(line)), notOpenApi.out.join("\n"));
});

test("an import that does not build fails, says why, and does not show the temporary path", async () => {
  const root = project();
  write(root, "bad.json", UNBUILDABLE);

  const tried = await sdkloom(root, "try", "bad.json", "--targets", "typescript", "--json");

  const text = tried.out.join("\n");
  assert.equal(tried.code, 1);
  assert.match(text, /the imported definition does not build/);
  assert.doesNotMatch(text, /sdkloom-try-/);
  assert.deepEqual(leftovers(), []);
});

test("a target whose SDK fails its checks fails the trial and keeps its diagnostics", async () => {
  const root = project();
  write(root, "proto.json", FAILING_TARGET);

  const tried = await sdkloom(root, "try", "proto.json", "--targets", "typescript", "--json");

  const report = JSON.parse(tried.out[0] as string) as { ok: boolean; import: { ok: boolean }; targets: { ok: boolean; build: { status: string }; test: { status: string; diagnostics: { message: string }[] } }[] };
  assert.equal(tried.code, 1);
  assert.equal(report.ok, false);
  assert.equal(report.import.ok, true);
  assert.equal(report.targets[0]?.ok, false);
  assert.equal(report.targets[0]?.build.status, "pass");
  assert.equal(report.targets[0]?.test.status, "fail");
  assert.ok(report.targets[0]?.test.diagnostics.some((entry) => /schema Foo/.test(entry.message)), tried.out.join("\n"));
  assert.doesNotMatch(tried.out.join("\n"), /sdkloom-try-/);
  assert.deepEqual(leftovers(), []);
});

test("the readable report of a failed target shows its diagnostics and the verdict", async () => {
  const root = project();
  write(root, "proto.json", FAILING_TARGET);

  const tried = await sdkloom(root, "try", "proto.json", "--targets", "typescript");

  assert.equal(tried.code, 1);
  assert.ok(tried.out.includes("typescript: build pass, test FAIL"), tried.out.join("\n"));
  assert.ok(tried.out.some((line) => /^ {2}error: .*schema Foo/.test(line)), tried.out.join("\n"));
  assert.equal(tried.out.at(-1), "Result: failed (1 target); nothing in your project was changed");
});

test("usage errors exit 2: no file, an unknown language, an unreadable project config", async () => {
  const root = project();
  write(root, "openapi.json", PETS);

  const noFile = await sdkloom(root, "try");
  const unknown = await sdkloom(root, "try", "openapi.json", "--targets", "cobol");
  writeFileSync(join(root, "sdkloom.config.ts"), "export default 42;\n");
  const brokenConfig = await sdkloom(root, "try", "openapi.json");

  assert.equal(noFile.code, 2);
  assert.match(noFile.err.join("\n"), /usage: sdkloom try <openapi-file>/);
  assert.equal(unknown.code, 2);
  assert.match(unknown.err.join("\n"), /unknown targets: cobol/);
  assert.equal(brokenConfig.code, 2);
  assert.match(brokenConfig.err.join("\n"), /sdkloom\.config\.ts/);
  assert.deepEqual(leftovers(), []);
});

test("without --targets the languages are the ones the project configures, and --targets overrides them", async () => {
  const root = project();
  write(root, "openapi.json", PETS);
  writeFileSync(
    join(root, "sdkloom.config.ts"),
    ['import { defineConfig } from "@sdkloom/core";', "export default defineConfig({", '  name: "x", version: "0.1.0", source: "sdk/index.ts",', '  targets: { typescript: { package: "x" } },', "});", ""].join("\n"),
  );

  const configured = await sdkloom(root, "try", "openapi.json", "--json");
  const named = await sdkloom(root, "try", "openapi.json", "--targets", "typescript", "--json");

  const languages = (result: { out: string[] }): string[] => (JSON.parse(result.out[0] as string) as { targets: { language: string }[] }).targets.map((target) => target.language);
  assert.deepEqual(languages(configured), ["typescript"]);
  assert.deepEqual(languages(named), ["typescript"]);
});
