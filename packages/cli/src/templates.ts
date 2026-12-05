// Files created by `sdkloom init`: a small, working petstore SDK project.

const CONFIG = [
  'import { defineConfig } from "@sdkloom/core";',
  "",
  "export default defineConfig({",
  '  name: "petstore",',
  '  version: "0.1.0",',
  '  source: "sdk/index.ts",',
  '  targets: { typescript: { package: "petstore-sdk" } },',
  "});",
  "",
].join("\n");

const DEFINITION = [
  'import { get, middleware, model, post, sdk, t } from "@sdkloom/core";',
  "",
  'const Pet = model("Pet", { id: t.string({ doc: "Pet id." }), name: t.string(), tag: t.optional(t.string()) }, { doc: "A pet." });',
  'const NewPet = model("NewPet", { name: t.string(), tag: t.optional(t.string()) });',
  "",
  'const bearer = middleware("bearer", { config: { apiKey: t.secret({ doc: "API key." }) } }, async (req, next, ctx) =>',
  '  next(req.withHeader("authorization", `Bearer ${ctx.config.apiKey}`)),',
  ");",
  "",
  'export default sdk("Petstore", {',
  '  doc: "A small pet store API.",',
  '  servers: { production: "https://petstore.example.com/v1" },',
  "  use: [bearer],",
  "  operations: {",
  '    getPet: get("/pets/{id}", { path: { id: t.string() }, returns: Pet, errors: { 404: "NotFound" }, doc: "Returns one pet." }),',
  '    listPets: get("/pets", { query: { limit: t.optional(t.int()) }, returns: t.list(Pet), doc: "Lists pets." }),',
  '    createPet: post("/pets", { body: NewPet, returns: Pet, doc: "Adds a pet." }),',
  "  },",
  "});",
  "",
].join("\n");

const TESTS = [
  'import { test } from "node:test";',
  'import assert from "node:assert/strict";',
  'import { NotFoundError } from "../generated/typescript/src/index.ts";',
  'import { examples, mockClient } from "../generated/typescript/src/testing.ts";',
  "",
  'test("getPet returns the pet and sends the API key", async () => {',
  '  const { client, mock } = mockClient({ apiKey: "secret" });',
  '  mock.getPet.returns(examples.Pet({ id: "p1", name: "Rex" }));',
  "",
  '  const pet = await client.getPet({ id: "p1" });',
  "",
  '  assert.equal(pet.name, "Rex");',
  '  assert.equal(mock.getPet.calls[0]?.header("authorization"), "Bearer secret");',
  "});",
  "",
  'test("getPet turns a 404 into NotFoundError", async () => {',
  "  const { client, mock } = mockClient();",
  '  mock.getPet.fails(404, { message: "no such pet" });',
  "",
  '  await assert.rejects(client.getPet({ id: "missing" }), NotFoundError);',
  "});",
  "",
].join("\n");

const SCENARIO = `${JSON.stringify(
  {
    id: "0001-get-pet",
    name: "getPet encodes the id in the path and decodes the pet",
    level: "MUST",
    requirements: ["PETSTORE-GET-PET"],
    config: { apiKey: "test" },
    call: { op: "getPet", args: { id: "p 1" } },
    expectRequest: { method: "GET", path: "/pets/p%201", headers: { authorization: "Bearer test" } },
    respond: { status: 200, json: { id: "p 1", name: "Rex" } },
    expect: { equals: { id: "p 1", name: "Rex" } },
  },
  null,
  2,
)}\n`;

export const TEMPLATE_FILES: readonly (readonly [string, string])[] = [
  [".gitignore", "generated/\ndist/\n"],
  ["sdkloom.config.ts", CONFIG],
  ["sdk/index.ts", DEFINITION],
  ["tests/pets.test.ts", TESTS],
  ["scenarios/0001-get-pet.json", SCENARIO],
];
