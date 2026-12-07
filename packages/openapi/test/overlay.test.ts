// Overlays: your renames, docs and exclusions live in a file of their own and apply again to every new version of the document.

import { test } from "node:test";
import assert from "node:assert/strict";
import { importOpenApi, OpenApiError, parseOverlay } from "@sdkloom/openapi";
import { load, zoo } from "./support.ts";

const OVERLAY = {
  info: { title: "Zoo Keeper" },
  operations: {
    listAnimals: { name: "animals", doc: "Every animal we keep" },
    "GET /animals/{id}": { name: "animal" },
    checkHealth: { exclude: true },
    createAnimal: { deprecated: true },
  },
  models: { Animal: { name: "Creature", doc: "Something that lives here", fields: { name: "What the keepers call it" } } },
};

test("an overlay renames and documents operations and models and excludes operations", async () => {
  const { source, warnings, summary } = importOpenApi(zoo(), { overlay: OVERLAY });
  const ir = await load(source);

  assert.equal(ir.name, "ZooKeeper");
  assert.deepEqual(ir.operations.map((operation) => operation.name).sort(), ["animal", "animals", "createAnimal", "listKeepers"]);
  assert.match(source, /animals: get\("\/animals", \{ returns: t\.list\(Creature\), doc: "Every animal we keep" \}\)/);
  assert.match(source, /const Creature = model\("Creature", \{ id: t\.string\(\), name: t\.string\(\{ doc: "What the keepers call it" \}\), habitat: t\.optional\(Habitat\) \}, \{ doc: "Something that lives here" \}\)/);
  assert.match(source, /deprecated: "Deprecated in the OpenAPI document\."/);
  assert.doesNotMatch(source, /checkHealth|\/health/);
  assert.deepEqual(warnings, []);
  assert.deepEqual(summary.operations, { total: 5, selected: 4 });
  assert.equal(summary.overlayApplied, 6);
});

test("re-importing an updated document with the same overlay keeps every user-authored change", async () => {
  const first = importOpenApi(zoo(), { overlay: OVERLAY });
  // The API grew: a new operation, a new field on Animal.
  const second = importOpenApi(zoo({ extraOperation: true, extraField: true }), { overlay: OVERLAY });
  const ir = await load(second.source);

  // What the overlay decided is the same in both imports…
  for (const kept of [/animals: get\("\/animals"/, /animal: get\("\/animals\/\{id\}"/, /const Creature = model\("Creature"/, /name: t\.string\(\{ doc: "What the keepers call it" \}\)/, /doc: "Something that lives here"/]) {
    assert.match(first.source, kept);
    assert.match(second.source, kept);
  }
  assert.doesNotMatch(second.source, /checkHealth/);
  // …and the new document's additions arrive.
  assert.match(second.source, /age: t\.optional\(t\.int\(\)\)/);
  assert.ok(ir.operations.some((operation) => operation.name === "listTickets"));
  assert.deepEqual(second.warnings, []);
});

test("overlay entries the new document no longer matches are reported, not silently dropped", () => {
  // listAnimals was renamed upstream: the overlay's entry for it matches nothing now.
  const { diagnostics, warnings } = importOpenApi(zoo({ renamedList: true }), { overlay: OVERLAY });

  const unused = diagnostics.filter((diagnostic) => diagnostic.code === "overlay-unused");
  assert.deepEqual(
    unused.map((diagnostic) => diagnostic.location),
    ["listAnimals"],
  );
  assert.equal(unused[0]?.lossy, false);
  assert.match(warnings.join("\n"), /changes operation listAnimals, but the document has no operation/);
});

test("an overlay can address an operation by method and path, and a model or field that does not exist is reported", () => {
  const { diagnostics } = importOpenApi(zoo(), {
    overlay: { operations: { "GET /keepers": { doc: "Who works here" } }, models: { Missing: { doc: "x" }, Animal: { fields: { nope: "x", habitat: "Where it lives" } } } },
  });

  assert.deepEqual(
    diagnostics.map((diagnostic) => `${diagnostic.code} ${diagnostic.location}`),
    ["overlay-unused Missing", "overlay-unused Animal.nope", "overlay-field-ref Animal.habitat"],
  );
});

test("an overlay's acknowledge list marks diagnostics as accepted", () => {
  const document = zoo() as { paths: Record<string, Record<string, Record<string, unknown>>> };
  document.paths["/animals/{id}"]!["get"]!["parameters"] = [{ name: "id", in: "path", required: true, schema: { type: "string" } }, { name: "session", in: "cookie", schema: { type: "string" } }];

  const open = importOpenApi(document);
  assert.deepEqual(open.diagnostics.map((diagnostic) => [diagnostic.code, diagnostic.acknowledged]), [["cookie-parameter", false]]);

  for (const accept of ["cookie-parameter", "cookie-parameter:getAnimal"]) {
    const accepted = importOpenApi(document, { overlay: { acknowledge: [accept] } });
    assert.deepEqual(accepted.diagnostics.map((diagnostic) => diagnostic.acknowledged), [true]);
  }
  const elsewhere = importOpenApi(document, { overlay: { acknowledge: ["cookie-parameter:listAnimals"] } });
  assert.deepEqual(elsewhere.diagnostics.map((diagnostic) => diagnostic.acknowledged), [false]);
});

test("a mistake in the overlay is named instead of ignored", () => {
  const bad = (overlay: unknown, message: RegExp): void =>
    assert.throws(() => parseOverlay(overlay), (error: unknown) => error instanceof OpenApiError && message.test(error.message), JSON.stringify(overlay));
  bad([], /the overlay must be an object/);
  bad({ operation: {} }, /unknown key operation \(known: operations, models, info, select, acknowledge\)/);
  bad({ operations: { a: { rename: "b" } } }, /operations\.a has unknown key rename/);
  bad({ operations: { a: { name: 3 } } }, /operations\.a\.name must be a non-empty string/);
  bad({ operations: { a: { exclude: "yes" } } }, /operations\.a\.exclude must be true or false/);
  bad({ models: { A: { fields: { x: "" } } } }, /models\.A\.fields\.x must be a non-empty string/);
  bad({ select: { tags: "pets" } }, /select\.tags must be a list of strings/);
  bad({ acknowledge: [1] }, /acknowledge\[0\] must be a non-empty string/);
  bad({ info: { title: [] } }, /info\.title must be a non-empty string/);
  bad({ models: [] }, /models must be an object/);
  assert.throws(() => importOpenApi(zoo(), { overlay: { operations: { a: { nme: "b" } } } }), (error: unknown) => error instanceof OpenApiError);
});

test("the overlay does not change the document that was passed in", () => {
  const document = zoo();
  const before = JSON.stringify(document);
  importOpenApi(document, { overlay: OVERLAY, select: { tags: ["animals"] } });
  assert.equal(JSON.stringify(document), before);
});

test("path items that are $refs are imported, and the overlay and the selection reach their operations", () => {
  const document = {
    openapi: "3.1.0",
    info: { title: "refs" },
    servers: [{ url: "https://api.test" }],
    paths: { "/x": { $ref: "#/components/pathItems/X" }, "/y": { get: { operationId: "getY", tags: ["y"], responses: { "200": { description: "ok" } } } } },
    components: { pathItems: { X: { get: { operationId: "getX", tags: ["x"], responses: { "200": { description: "ok" } } }, post: { operationId: "postX", responses: { "200": { description: "ok" } } } } } },
  };
  const operations = (source: string): string[] => [...source.matchAll(/^\s+(\w+): (?:get|post)\(/gm)].map((match) => match[1] ?? "");

  assert.deepEqual(operations(importOpenApi(document).source), ["getX", "postX", "getY"]);
  assert.deepEqual(operations(importOpenApi(document, { overlay: { operations: { getX: { name: "fetchX" }, postX: { exclude: true } } } }).source), ["fetchX", "getY"]);
  assert.deepEqual(operations(importOpenApi(document, { select: { tags: ["x"] } }).source), ["getX"]);
  // The shared component is left as it was: each use gets its own copy.
  assert.equal(JSON.stringify(document).includes("fetchX"), false);
});
