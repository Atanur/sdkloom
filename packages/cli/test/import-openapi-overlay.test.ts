// sdkloom import openapi: overlays that survive re-importing, subsets, --strict, and the machine-readable reports.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/run.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const roots: string[] = [];
after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

async function sdkloom(root: string, ...argv: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, { cwd: root, out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out, err };
}

async function project(): Promise<string> {
  const root = mkdtempSync(join(REPO, ".tmp", "overlay-"));
  roots.push(root);
  assert.equal((await sdkloom(root, "init", "--targets", "typescript", "--empty")).code, 0);
  return root;
}

const json = (schema: unknown): unknown => ({ "200": { description: "ok", content: { "application/json": { schema } } } });

/** A pet API; `v2` adds an operation and a field, `cookie` adds a cookie parameter (which sdkloom cannot carry over). */
function pets(change: { v2?: boolean; cookie?: boolean } = {}): unknown {
  return {
    openapi: "3.0.3",
    info: { title: "Pets", version: change.v2 === true ? "2.0.0" : "1.0.0" },
    servers: [{ url: "https://api.pets.test" }],
    paths: {
      "/pets": { get: { operationId: "listPets", tags: ["pets"], summary: "List pets", responses: json({ type: "array", items: { $ref: "#/components/schemas/Pet" } }) } },
      "/pets/{id}": {
        get: {
          operationId: "getPet",
          tags: ["pets"],
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }, ...(change.cookie === true ? [{ name: "session", in: "cookie", schema: { type: "string" } }] : [])],
          responses: json({ $ref: "#/components/schemas/Pet" }),
        },
      },
      "/owners": { get: { operationId: "listOwners", tags: ["people"], responses: json({ type: "array", items: { $ref: "#/components/schemas/Owner" } }) } },
      ...(change.v2 === true ? { "/vets": { get: { operationId: "listVets", tags: ["people"], responses: json({ type: "array", items: { type: "string" } }) } } } : {}),
    },
    components: {
      schemas: {
        Pet: { type: "object", required: ["id"], properties: { id: { type: "string" }, name: { type: "string" }, ...(change.v2 === true ? { weight: { type: "number" } } : {}) } },
        Owner: { type: "object", required: ["name"], properties: { name: { type: "string" } } },
      },
    },
  };
}

const OVERLAY = { operations: { listPets: { name: "pets", doc: "Every pet in the clinic" }, listOwners: { exclude: true } }, models: { Pet: { name: "Patient", doc: "A pet in our care" } } };

const write = (root: string, file: string, value: unknown): void => writeFileSync(join(root, file), typeof value === "string" ? value : JSON.stringify(value));
const definition = (root: string): string => readFileSync(join(root, "sdk", "index.ts"), "utf8");

test("importing a newer document again with the same overlay keeps the overlay's changes", async () => {
  const root = await project();
  write(root, "openapi.json", pets());
  write(root, "overlay.json", OVERLAY);

  const first = await sdkloom(root, "import", "openapi", "openapi.json", "--overlay", "overlay.json");
  assert.equal(first.code, 0, first.err.join("\n"));
  assert.match(first.out.join("\n"), /applied 3 overlay entries/);
  assert.match(definition(root), /pets: get\("\/pets", \{ returns: t\.list\(Patient\), doc: "Every pet in the clinic" \}\)/);
  assert.doesNotMatch(definition(root), /listOwners/);

  // The author keeps working on the definition; a plain re-import would not overwrite it.
  const refused = await sdkloom(root, "import", "openapi", "openapi.json", "--overlay", "overlay.json");
  assert.equal(refused.code, 1);
  assert.match(refused.err.join("\n"), /already exists; not overwriting it \(pass --force/);

  write(root, "openapi.json", pets({ v2: true }));
  const second = await sdkloom(root, "import", "openapi", "openapi.json", "--overlay", "overlay.json", "--force");
  assert.equal(second.code, 0, second.err.join("\n"));
  assert.match(second.out.join("\n"), /replaced the previous import/);
  const source = definition(root);
  assert.match(source, /pets: get\("\/pets", \{ returns: t\.list\(Patient\), doc: "Every pet in the clinic" \}\)/);
  assert.match(source, /const Patient = model\("Patient", \{ id: t\.string\(\), name: t\.optional\(t\.string\(\)\), weight: t\.optional\(t\.number\(\)\) \}, \{ doc: "A pet in our care" \}\)/);
  assert.match(source, /listVets: get\("\/vets"/);
  assert.doesNotMatch(source, /listOwners/);
  assert.equal((await sdkloom(root, "build")).code, 0);
});

test("--tags, --operations and --models keep a subset and only the schemas it uses", async () => {
  const root = await project();
  write(root, "openapi.json", pets());

  const tags = await sdkloom(root, "import", "openapi", "openapi.json", "--tags", "pets");
  assert.equal(tags.code, 0, tags.err.join("\n"));
  assert.match(tags.out.join("\n"), /kept 2 of 3 operations, declared 1 of 2 schemas/);
  assert.doesNotMatch(definition(root), /listOwners|Owner/);

  const operations = await sdkloom(root, "import", "openapi", "openapi.json", "--out", "sdk/owners.ts", "--operations", "listOwners, GET /pets/{id}");
  assert.equal(operations.code, 0, operations.err.join("\n"));
  const owners = readFileSync(join(root, "sdk", "owners.ts"), "utf8");
  assert.match(owners, /listOwners/);
  assert.match(owners, /getPet/);
  assert.doesNotMatch(owners, /listPets/);

  const byModel = await sdkloom(root, "import", "openapi", "openapi.json", "--out", "sdk/by-model.ts", "--models", "Owner");
  assert.equal(byModel.code, 0, byModel.err.join("\n"));
  assert.deepEqual([...readFileSync(join(root, "sdk", "by-model.ts"), "utf8").matchAll(/^\s+(\w+): get\(/gm)].map((match) => match[1]), ["listOwners"]);

  const nothing = await sdkloom(root, "import", "openapi", "openapi.json", "--out", "sdk/none.ts", "--tags", "zebras");
  assert.equal(nothing.code, 1);
  assert.match(nothing.err.join("\n"), /the selection matches no operation for: tag zebras/);
  assert.equal(existsSync(join(root, "sdk", "none.ts")), false);
});

test("--strict fails and writes nothing when a construct is omitted or approximated; acknowledging it passes", async () => {
  const root = await project();
  write(root, "openapi.json", pets({ cookie: true }));
  const sample = definition(root);

  const strict = await sdkloom(root, "import", "openapi", "openapi.json", "--strict");
  assert.equal(strict.code, 1);
  assert.match(strict.err.join("\n"), /--strict: 1 construct could not be carried over exactly; nothing was written\n {2}cookie-parameter getPet: getPet: cookie parameter session is not supported; left out/);
  assert.equal(definition(root), sample, "the sample from init is still there");

  // Without --strict the same import goes through with a warning.
  const lenient = await sdkloom(root, "import", "openapi", "openapi.json", "--out", "sdk/lenient.ts");
  assert.equal(lenient.code, 0, lenient.err.join("\n"));
  assert.match(lenient.out.join("\n"), /warning: getPet: cookie parameter session is not supported/);

  write(root, "accept.json", { acknowledge: ["cookie-parameter:getPet"] });
  const accepted = await sdkloom(root, "import", "openapi", "openapi.json", "--strict", "--overlay", "accept.json");
  assert.equal(accepted.code, 0, accepted.err.join("\n"));
  assert.match(definition(root), /Imported from an OpenAPI/);

  // A subset that leaves the lossy operation out is clean too.
  const subset = await sdkloom(root, "import", "openapi", "openapi.json", "--strict", "--force", "--operations", "listPets");
  assert.equal(subset.code, 0, subset.err.join("\n"));
});

test("--json prints the report, --diagnostics saves it, --checklist writes the review list", async () => {
  const root = await project();
  write(root, "openapi.json", pets({ cookie: true }));

  const result = await sdkloom(root, "import", "openapi", "openapi.json", "--json", "--diagnostics", "out/report.json", "--checklist", "out/review.md");

  assert.equal(result.code, 0, result.err.join("\n"));
  assert.equal(result.out.length, 1, "only the JSON report is printed");
  const printed = JSON.parse(result.out[0] ?? "") as Record<string, unknown>;
  assert.equal(printed["schemaVersion"], 1);
  assert.equal(printed["command"], "import openapi");
  assert.equal(printed["input"], "openapi.json");
  assert.equal(printed["ok"], true);
  assert.equal(printed["written"], true);
  assert.deepEqual(printed["summary"], { operations: { total: 3, selected: 3 }, models: { total: 2, declared: 2 }, overlayApplied: 0 });
  const diagnostics = printed["diagnostics"] as Record<string, unknown>[];
  assert.deepEqual(
    diagnostics.map((diagnostic) => [diagnostic["code"], diagnostic["location"], diagnostic["lossy"], diagnostic["acknowledged"]]),
    [["cookie-parameter", "getPet", true, false]],
  );
  assert.deepEqual(diagnostics[0]?.["fragment"], { name: "session", in: "cookie", schema: { type: "string" } });

  const saved = JSON.parse(readFileSync(join(root, "out", "report.json"), "utf8")) as Record<string, unknown>;
  assert.deepEqual(saved, printed, "the saved report is the printed one");
  assert.match(readFileSync(join(root, "out", "review.md"), "utf8"), /- \[ \] \*\*cookie-parameter\*\* \(lossy\) `getPet`/);
});

test("--json with --strict reports the failure as JSON and exits 1", async () => {
  const root = await project();
  write(root, "openapi.json", pets({ cookie: true }));

  const result = await sdkloom(root, "import", "openapi", "openapi.json", "--strict", "--json", "--diagnostics", "report.json");

  assert.equal(result.code, 1);
  const printed = JSON.parse(result.out[0] ?? "") as Record<string, unknown>;
  assert.equal(printed["ok"], false);
  assert.equal(printed["strict"], true);
  assert.equal(printed["written"], false);
  assert.match(String(printed["error"]), /--strict: 1 construct/);
  assert.deepEqual(JSON.parse(readFileSync(join(root, "report.json"), "utf8")), printed);
});

test("the saved report says what happened without --json too: written, or refused by --strict", async () => {
  const root = await project();
  write(root, "openapi.json", pets({ cookie: true }));
  const saved = (): Record<string, unknown> => JSON.parse(readFileSync(join(root, "report.json"), "utf8")) as Record<string, unknown>;

  assert.equal((await sdkloom(root, "import", "openapi", "openapi.json", "--strict", "--diagnostics", "report.json")).code, 1);
  assert.deepEqual([saved()["ok"], saved()["written"]], [false, false]);

  assert.equal((await sdkloom(root, "import", "openapi", "openapi.json", "--diagnostics", "report.json")).code, 0);
  assert.deepEqual([saved()["ok"], saved()["written"]], [true, true]);

  // The definition is written but does not build: the report is not ok.
  const bad = pets() as { paths: Record<string, Record<string, { parameters?: unknown[] }>> };
  bad.paths["/pets"]!["get"]!.parameters = [{ name: "q", in: "query", schema: { oneOf: [{ type: "integer" }, { type: "object", properties: { a: { type: "string" } } }] } }];
  write(root, "bad.json", bad);
  assert.equal((await sdkloom(root, "import", "openapi", "bad.json", "--force", "--diagnostics", "report.json")).code, 1);
  assert.deepEqual([saved()["ok"], saved()["written"]], [false, true]);
  assert.match(String(saved()["error"]), /does not build/);
});

test("--dry-run reports without writing a definition, even where one exists", async () => {
  const root = await project();
  write(root, "openapi.json", pets());
  assert.equal((await sdkloom(root, "import", "openapi", "openapi.json")).code, 0);
  const before = definition(root);
  write(root, "openapi.json", pets({ v2: true }));

  const dry = await sdkloom(root, "import", "openapi", "openapi.json", "--dry-run");

  assert.equal(dry.code, 0, dry.err.join("\n"));
  assert.match(dry.out.join("\n"), /checked openapi\.json; nothing was written \(--dry-run\)/);
  assert.equal(definition(root), before);
});

test("an overlay or selection that cannot be used is a clear error and nothing is written", async () => {
  const root = await project();
  write(root, "openapi.json", pets());
  write(root, "broken.json", "{ nope");
  write(root, "typo.json", { operation: {} });
  write(root, "emptied.json", { operations: { listPets: { exclude: true }, getPet: { exclude: true } } });
  const sample = definition(root);

  const missing = await sdkloom(root, "import", "openapi", "openapi.json", "--overlay", "absent.json");
  assert.equal(missing.code, 1);
  assert.match(missing.err.join("\n"), /could not read the overlay absent\.json as JSON/);
  const broken = await sdkloom(root, "import", "openapi", "openapi.json", "--overlay", "broken.json");
  assert.equal(broken.code, 1);
  assert.match(broken.err.join("\n"), /could not read the overlay broken\.json as JSON/);
  const typo = await sdkloom(root, "import", "openapi", "openapi.json", "--overlay", "typo.json");
  assert.equal(typo.code, 1);
  assert.match(typo.err.join("\n"), /overlay: the overlay has unknown key operation/);
  const emptied = await sdkloom(root, "import", "openapi", "openapi.json", "--tags", "pets", "--overlay", "emptied.json");
  assert.equal(emptied.code, 1);
  assert.match(emptied.err.join("\n"), /no operation is left/);

  assert.equal(definition(root), sample);
});

test("the usage text names the new flags", async () => {
  const root = await project();

  const help = await sdkloom(root, "help");

  const text = help.out.join("\n");
  for (const flag of ["--overlay", "--tags", "--operations", "--models", "--strict", "--diagnostics", "--checklist", "--dry-run", "--force", "--openapi"]) assert.ok(text.includes(flag), flag);
  assert.equal((await sdkloom(root, "import", "openapi")).code, 2);
});
