import { test } from "node:test";
import assert from "node:assert/strict";
import { del, extract, get, model, sdk, t } from "@sdkloom/core";
import { callSignature, changelogEntry, diffApi, migrationGuide } from "../src/index.ts";

const Pet = model("Pet", { id: t.string(), name: t.string(), tag: t.optional(t.string()) });
const before = extract(
  sdk("Petstore", {
    servers: { production: "https://api.example.com" },
    operations: {
      getOwnerPet: get("/owners/{owner}/pets/{pet}", { path: { owner: t.string(), pet: t.string() }, query: { "x-expand": t.optional(t.string()) }, returns: Pet }),
      deletePet: del("/pets/{id}", { path: { id: t.string() } }),
    },
  }),
).ir;
const after = extract(
  sdk("Petstore", {
    servers: { production: "https://api.example.com" },
    operations: {
      getOwnerPet: get("/owners/{owner}/pets/{pet}", { path: { pet: t.string(), owner: t.string() }, query: { "x-expand": t.optional(t.string()) }, returns: model("Pet", { id: t.string(), tag: t.optional(t.string()), age: t.optional(t.int()) }) }),
      deletePet: del("/pets/{id}", { path: { id: t.string() } }),
    },
  }),
).ir;

test("call signatures in each language", () => {
  const operation = before.operations.find((item) => item.name === "getOwnerPet");
  assert.ok(operation !== undefined);
  assert.equal(callSignature(operation, "typescript"), 'await client.getOwnerPet({ owner, pet, "x-expand"? })');
  assert.equal(callSignature(operation, "python"), "client.get_owner_pet(owner, pet, x_expand=…)");
  assert.equal(callSignature(operation, "java"), "client.getOwnerPet(owner, pet, GetOwnerPetParams.builder()…build())");
});

test("a changelog entry lists breaking and other changes; a migration guide shows before and after code", () => {
  const changes = diffApi(before, after);
  const entry = changelogEntry("2.0.0", "2026-12-05", changes);
  const guide = migrationGuide("2.0.0", before, after, changes);

  assert.match(entry, /^## 2\.0\.0 — 2026-12-05\n\n### Breaking\n\n- `types\.Pet\.name`: field name was removed \(all languages\)\n- `operations\.getOwnerPet\.params`: getOwnerPet takes its path parameters in the order pet, owner \(python, java, go, rust, csharp\)\n\n### Added and changed\n\n- `types\.Pet\.age`: field age was added \(optional\)\n/);
  assert.match(guide, /^# Migrating to 2\.0\.0\n\n2 breaking changes\./);
  assert.match(guide, /\*\*python\*\*\n\n```python\n# before\nclient\.get_owner_pet\(owner, pet, x_expand=…\)\n# after\nclient\.get_owner_pet\(pet, owner, x_expand=…\)\n```/);
  assert.match(guide, /\*\*java\*\*\n\n```java\n\/\/ before\npet\.name\(\)\n\/\/ after\n\(removed\)\n```/);
  assert.doesNotMatch(guide, /\*\*typescript\*\*\n\n```ts\n\/\/ before\nawait client\.getOwnerPet/);
  assert.equal(changelogEntry("1.0.1", "2026-12-06", []), "## 1.0.1 — 2026-12-06\n\nNo API changes.\n");
});

test("a change that only breaks a language the SDK does not have is not breaking for it", async () => {
  const { bumpOf } = await import("../src/index.ts");
  const goOnly = { rule: "FIELD-NULLABLE", path: "types.Pet.tag", message: "types.Pet.tag may now be null", bump: { typescript: "minor", python: "minor", java: "minor", go: "major", rust: "minor", csharp: "minor" } } as const;

  assert.equal(bumpOf([goOnly]), "major");
  assert.equal(bumpOf([goOnly], ["typescript", "python"]), "minor");
  assert.doesNotMatch(changelogEntry("1.1.0", "2026-12-05", [goOnly], ["typescript", "python"]), /### Breaking/);
});
