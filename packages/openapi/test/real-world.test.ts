// What real documents (GitHub, Stripe, DigitalOcean…) do that the importer must carry over or report, never turn into a
// definition the IR refuses: nullable bodies, unions and objects in parameters, odd enums, readOnly/writeOnly, 4XX, webhooks.

import { test } from "node:test";
import assert from "node:assert/strict";
import { importOpenApi } from "@sdkloom/openapi";
import { load } from "./support.ts";

const ref = (name: string): { $ref: string } => ({ $ref: `#/components/schemas/${name}` });
const ok = (schema: unknown): Record<string, unknown> => ({ "200": { description: "ok", content: { "application/json": { schema } } } });

function document(paths: Record<string, unknown>, schemas: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): unknown {
  return { openapi: "3.0.3", info: { title: "real" }, servers: [{ url: "https://api.test" }], paths, components: { schemas }, ...extra };
}

const get = (operation: Record<string, unknown>): Record<string, unknown> => ({ "/x": { get: { operationId: "op", responses: ok({ type: "string" }), ...operation } } });
const codes = (result: ReturnType<typeof importOpenApi>): string[] => result.diagnostics.map((diagnostic) => diagnostic.code);

test("a nullable response body is a nullable result in the IR", async () => {
  const schemas = { Pet: { type: "object", required: ["id"], properties: { id: { type: "string" } } }, MaybePet: { nullable: true, allOf: [ref("Pet")] } };
  const result = importOpenApi(
    document({
      "/a": { get: { operationId: "inline", responses: ok({ type: "object", nullable: true, properties: { id: { type: "string" } } }) } },
      "/b": { get: { operationId: "viaRef", responses: ok({ oneOf: [ref("Pet"), { type: "null" }] }) } },
      "/c": { get: { operationId: "list", responses: ok({ type: "array", nullable: true, items: ref("Pet") }) } },
      "/d": { get: { operationId: "plain", responses: ok(ref("Pet")) } },
      "/e": { get: { operationId: "component", responses: ok(ref("MaybePet")) } },
    }, schemas),
  );
  const ir = await load(result.source);

  const nullable = (name: string): boolean | undefined => ir.operations.find((operation) => operation.name === name)?.returnsNullable;
  assert.deepEqual(["inline", "viaRef", "list", "plain"].map(nullable), [true, true, true, undefined]);
  assert.match(result.source, /returns: t\.nullable\(Pet\)/);
  assert.equal(codes(result).includes("nullable-dropped"), false);
});

test("null where sdkloom allows none (items, map values, bodies, events, error bodies, parameters) is read as non-null and reported", async () => {
  const nullableString = { type: "string", nullable: true };
  const result = importOpenApi(
    document({
      "/x": {
        post: {
          operationId: "op",
          parameters: [{ name: "q", in: "query", schema: nullableString }],
          requestBody: { content: { "application/json": { schema: { type: "object", nullable: true, properties: { a: { type: "array", items: nullableString } } } } } },
          responses: {
            "200": { description: "ok", content: { "application/json": { schema: { type: "array", items: { type: "object", nullable: true, properties: { id: { type: "string" } } } } } } },
            "404": { description: "gone", content: { "application/json": { schema: { type: "object", nullable: true, properties: { m: { type: "string" } } } } } },
          },
        },
      },
      "/events": { get: { operationId: "events", responses: { "200": { description: "s", content: { "text/event-stream": { itemSchema: { properties: { data: { type: "object", nullable: true, properties: { id: { type: "string" } } } } } } } } } } },
      "/map": { get: { operationId: "map", responses: ok({ type: "object", additionalProperties: nullableString }) } },
    }),
  );
  const ir = await load(result.source);

  assert.deepEqual(ir.operations.map((operation) => operation.name), ["op", "events", "map"]);
  assert.ok(codes(result).filter((code) => code === "nullable-dropped").length >= 6);
  assert.ok(result.diagnostics.filter((diagnostic) => diagnostic.code === "nullable-dropped").every((diagnostic) => diagnostic.lossy));
});

test("a oneOf, anyOf, object or nested list in a parameter becomes a string and is reported", async () => {
  const result = importOpenApi(
    document(
      {
        "/x/{id}": {
          get: {
            operationId: "op",
            parameters: [
              { name: "id", in: "path", required: true, schema: { oneOf: [{ type: "integer" }, { type: "string" }] } },
              { name: "either", in: "query", schema: { anyOf: [{ type: "integer" }, { type: "object", properties: { a: { type: "string" } } }] } },
              { name: "obj", in: "query", schema: { type: "object", additionalProperties: { type: "string" } } },
              { name: "nested", in: "query", schema: { type: "array", items: { type: "array", items: { type: "string" } } } },
              { name: "ids", in: "query", schema: { type: "array", items: ref("Pet") } },
              { name: "X-Choice", in: "header", schema: { oneOf: [{ type: "integer" }, { type: "boolean" }] } },
              { name: "pick", in: "query", schema: ref("Choice") },
              { name: "legacy", in: "query", content: { "application/json": { schema: { type: "object" } } } },
            ],
            responses: ok({ type: "string" }),
          },
        },
      },
      { Pet: { type: "object", properties: { id: { type: "string" } } }, Choice: { oneOf: [{ type: "integer" }, { type: "string" }] } },
    ),
  );
  const ir = await load(result.source);

  const params = ir.operations[0]?.params ?? [];
  assert.equal(params.length, 8);
  assert.ok(params.every((param) => param.type.kind === "primitive" && param.type.name === "string"));
  assert.equal(codes(result).filter((code) => code === "parameter-type-approximated").length, 8);
});

test("style and explode: a form list is repeated, other styles are strings, an object is expanded into parameters", async () => {
  const result = importOpenApi(
    document({
      "/x/{ids}/{label}": {
        get: {
          operationId: "op",
          parameters: [
            { name: "ids", in: "path", required: true, style: "simple", schema: { type: "array", items: { type: "string" } } },
            { name: "label", in: "path", required: true, style: "label", schema: { type: "integer" } },
            { name: "tags", in: "query", schema: { type: "array", items: { type: "string" } } },
            { name: "csv", in: "query", explode: false, schema: { type: "array", items: { type: "string" } } },
            { name: "pipes", in: "query", style: "pipeDelimited", schema: { type: "array", items: { type: "string" } } },
            { name: "filter", in: "query", required: true, style: "deepObject", explode: true, schema: { type: "object", required: ["kind"], properties: { kind: { type: "string" }, limit: { type: "integer" } } } },
            { name: "page", in: "query", schema: { type: "object", properties: { number: { type: "integer" } } } },
            { name: "X-List", in: "header", schema: { type: "array", items: { type: "string" } } },
          ],
          responses: ok({ type: "string" }),
        },
      },
    }),
  );
  const ir = await load(result.source);

  const byName = new Map((ir.operations[0]?.params ?? []).map((param) => [param.name, param] as const));
  assert.equal(byName.get("tags")?.type.kind, "list");
  assert.deepEqual([...byName.keys()].sort(), ["csv", "filterKind", "filterLimit", "ids", "label", "number", "pipes", "tags", "xList"].sort());
  assert.equal(byName.get("filterKind")?.wire, "filter[kind]");
  assert.equal(byName.get("filterKind")?.optional, false);
  assert.equal(byName.get("filterLimit")?.optional, true);
  for (const name of ["ids", "label", "csv", "pipes", "xList"]) assert.deepEqual(byName.get(name)?.type, { kind: "primitive", name: "string" }, name);
  assert.equal(codes(result).filter((code) => code === "parameter-style-unsupported").length, 5);
  assert.equal(codes(result).filter((code) => code === "parameter-expanded").length, 2);
});

test("an object parameter whose properties clash with another parameter stays a string", async () => {
  const result = importOpenApi(
    document(get({ parameters: [{ name: "limit", in: "query", schema: { type: "integer" } }, { name: "page", in: "query", schema: { type: "object", properties: { limit: { type: "integer" } } } }] })),
  );
  const ir = await load(result.source);

  assert.deepEqual(ir.operations[0]?.params.map((param) => param.name), ["limit", "page"]);
  assert.ok(codes(result).includes("parameter-type-approximated"));
});

test("enums keep what the IR accepts: empty and repeated values are left out, a list with nothing left is a string", async () => {
  const result = importOpenApi(
    document(
      get({ responses: ok(ref("Thing")) }),
      {
        Thing: {
          type: "object",
          properties: {
            state: { type: "string", enum: ["open", "", "closed", "open"] },
            blank: { type: "string", enum: [""] },
            mixed: { type: "string", enum: ["a", 1, 2] },
            numbers: { type: "integer", enum: [1, 2] },
            orNull: { type: "string", nullable: true, enum: ["x", "y", null] },
          },
        },
      },
    ),
  );
  const ir = await load(result.source);

  assert.match(result.source, /state: t\.optional\(t\.enum\(\["open", "closed"\]\)\)/);
  assert.match(result.source, /blank: t\.optional\(t\.string\(\)\)/);
  assert.match(result.source, /mixed: t\.optional\(t\.enum\(\["a"\]\)\)/);
  assert.match(result.source, /orNull: t\.optional\(t\.nullable\(t\.enum\(\["x", "y"\]\)\)\)/);
  assert.equal(ir.operations.length, 1);
  const dropped = result.diagnostics.filter((diagnostic) => diagnostic.code === "enum-value-dropped");
  assert.equal(dropped.length, 2);
  assert.ok(dropped.every((diagnostic) => !diagnostic.lossy));
  assert.ok(result.diagnostics.filter((diagnostic) => diagnostic.code === "enum-non-string").every((diagnostic) => diagnostic.lossy));
});

test("readOnly properties are left out of requests and writeOnly ones out of responses", async () => {
  const schemas = {
    User: {
      type: "object",
      required: ["id", "name", "password"],
      properties: { id: { type: "string", readOnly: true }, name: { type: "string" }, password: { type: "string", writeOnly: true }, created: { allOf: [{ $ref: "#/components/schemas/Stamp" }] } },
    },
    Stamp: { type: "string", readOnly: true },
    Team: { type: "object", required: ["lead"], properties: { lead: ref("User") } },
    Plain: { type: "object", properties: { id: { type: "string" } } },
  };
  const result = importOpenApi(
    document(
      {
        "/users": { post: { operationId: "createUser", requestBody: { content: { "application/json": { schema: ref("User") } } }, responses: ok(ref("User")) } },
        "/teams": { put: { operationId: "putTeam", requestBody: { content: { "application/json": { schema: ref("Team") } } }, responses: ok(ref("Team")) } },
        "/plain": { post: { operationId: "plain", requestBody: { content: { "application/json": { schema: ref("Plain") } } }, responses: ok(ref("Plain")) } },
      },
      schemas,
    ),
  );
  const ir = await load(result.source);

  const fieldsOf = (name: string): string[] => {
    const type = ir.types.find((named) => named.name === name)?.type;
    return type?.kind === "object" ? type.fields.map((field) => field.name) : [];
  };
  assert.deepEqual(fieldsOf("User"), ["id", "name", "created"]);
  assert.deepEqual(fieldsOf("UserInput"), ["name", "password"]);
  assert.deepEqual(fieldsOf("TeamInput"), ["lead"]);
  assert.equal(ir.types.filter((named) => named.name === "Plain" || named.name === "PlainInput").length, 1);
  assert.deepEqual(ir.operations.find((operation) => operation.name === "createUser")?.body, { kind: "ref", name: "UserInput" });
  assert.deepEqual(ir.operations.find((operation) => operation.name === "createUser")?.returns, { kind: "ref", name: "User" });
});

test("default and 4XX/5XX responses are the generic ApiError, a 2XX is the result; a dropped JSON body is lossy, a bare one is a note", async () => {
  const typed = { description: "err", content: { "application/json": { schema: { type: "object", properties: { message: { type: "string" } } } } } };
  const bare = { description: "err" };
  const result = importOpenApi(
    document(get({ responses: { "2XX": { description: "ok", content: { "application/json": { schema: { type: "string" } } } }, "404": typed, "4XX": typed, "5XX": bare, default: bare } })),
  );
  const ir = await load(result.source);

  const operation = ir.operations[0];
  assert.deepEqual(operation?.returns, { kind: "primitive", name: "string" });
  assert.deepEqual(operation?.errors.map((entry) => entry.status), [404]);
  const dropped = result.diagnostics.find((diagnostic) => diagnostic.code === "error-range-body-dropped");
  const generic = result.diagnostics.find((diagnostic) => diagnostic.code === "error-range-generic");
  assert.equal(dropped?.lossy, true);
  assert.match(dropped?.message ?? "", /the 4XX response describes a JSON body/);
  assert.equal(generic?.lossy, false);
  assert.match(generic?.message ?? "", /the 5XX, default responses cover statuses/);
  assert.equal(codes(result).includes("response-ignored"), false);
});

test("OpenAPI 3.1 webhooks: their payloads are models, each one is listed, and the missing signature is reported", async () => {
  const result = importOpenApi({
    openapi: "3.1.0",
    info: { title: "hooks" },
    servers: [{ url: "https://api.test" }],
    paths: { "/ping": { get: { operationId: "ping", responses: ok({ type: "string" }) } } },
    webhooks: {
      newPet: { post: { requestBody: { content: { "application/json": { schema: ref("Pet") } } }, responses: { "200": { description: "ok" } } } },
      bare: { post: { responses: { "200": { description: "ok" } } } },
    },
    components: { schemas: { Pet: { type: "object", required: ["id"], properties: { id: { type: "string" } } } } },
  });
  const ir = await load(result.source);

  assert.match(result.source, /const Pet = model\("Pet", \{ id: t\.string\(\) \}\)/);
  assert.equal(ir.operations.length, 1);
  assert.match(result.source, /\/\/ Webhook newPet: payload Pet\. Add it to `webhooks`/);
  assert.match(result.source, /\/\/ Webhook bare \(no JSON payload in the document\)/);
  const hook = result.diagnostics.find((diagnostic) => diagnostic.code === "webhooks-ignored");
  assert.ok(hook?.lossy);
  assert.match(hook?.message ?? "", /signature/);
});

// Every construct in every place: whatever the importer writes, the IR accepts.
const CONSTRUCTS: Readonly<Record<string, unknown>> = {
  string: { type: "string" },
  nullableString: { type: "string", nullable: true },
  enum: { type: "string", enum: ["a", "b"] },
  emptyEnum: { type: "string", enum: ["", "a"] },
  intEnum: { type: "integer", enum: [1, 2] },
  list: { type: "array", items: { type: "string" } },
  nullableItems: { type: "array", items: { type: "string", nullable: true } },
  object: { type: "object", properties: { a: { type: "string" } } },
  nullableObject: { type: ["object", "null"], properties: { a: { type: "string" } } },
  map: { type: "object", additionalProperties: { type: "integer" } },
  mapOfUnion: { type: "object", additionalProperties: { oneOf: [{ type: "string" }, { type: "integer" }] } },
  oneOfKinds: { oneOf: [{ type: "string" }, { type: "array", items: { type: "string" } }] },
  oneOfSame: { oneOf: [{ type: "string" }, { type: "string", enum: ["a"] }] },
  anyOfNull: { anyOf: [{ type: "string" }, { type: "null" }] },
  refUnion: { oneOf: [ref("Cat"), ref("Dog")], discriminator: { propertyName: "kind" } },
  refPlain: ref("Cat"),
  refReadOnly: ref("Account"),
  allOf: { allOf: [ref("Cat"), { type: "object", properties: { extra: { type: "string" } } }] },
  binary: { type: "string", format: "binary" },
  free: { type: "object" },
  recursive: ref("Node"),
  date: { type: "string", format: "date" },
  uuid: { type: "string", format: "uuid" },
  nullableDate: { type: "string", format: "date", nullable: true },
  bytes: { type: "string", format: "byte" },
  nullableBytes: { type: "string", format: "byte", nullable: true },
  anything: {},
  anythingTrue: true,
  freeObject: { type: "object", additionalProperties: true },
  listOfAnything: { type: "array", items: {} },
  mapOfBytes: { type: "object", additionalProperties: { type: "string", format: "byte" } },
  listOfBytes: { type: "array", items: { type: "string", format: "byte" } },
  oneOfModels: { oneOf: [ref("Cat"), ref("Dog")] },
  oneOfModelsRequired: ref("Pair"),
  oneOfModelAndString: { oneOf: [ref("Account"), { type: "string" }] },
  oneOfBytes: { oneOf: [{ type: "string", format: "byte" }, { type: "integer" }] },
  recursiveTree: ref("Tree"),
  recursiveClause: ref("Clause"),
  recursiveExpr: ref("Expr"),
  folder: ref("Folder"),
  infinite: ref("Forever"),
  jsonLike: ref("Json"),
};
const COMPONENTS = {
  Cat: { type: "object", required: ["kind"], properties: { kind: { type: "string" }, name: { type: "string" } } },
  Dog: { type: "object", required: ["kind"], properties: { kind: { type: "string" }, bark: { type: "boolean" } } },
  Account: { type: "object", required: ["id"], properties: { id: { type: "string", readOnly: true }, secret: { type: "string", writeOnly: true } } },
  Node: { type: "object", properties: { next: ref("Node"), value: { type: "string" } } },
  Pair: { oneOf: [ref("Cat"), ref("Dog2")] },
  Dog2: { type: "object", required: ["kind", "bark"], properties: { kind: { type: "string" }, bark: { type: "boolean" } } },
  Tree: { type: "object", required: ["label", "children"], properties: { label: { type: "string" }, children: { type: "array", items: ref("Tree") }, parent: { ...ref("Tree"), nullable: true }, data: {} } },
  Condition: { type: "object", required: ["field"], properties: { field: { type: "string" } } },
  Group: { type: "object", required: ["op", "clauses"], properties: { op: { type: "string" }, clauses: { type: "array", items: ref("Clause") } } },
  Clause: { oneOf: [ref("Condition"), ref("Group")] },
  Literal: { type: "object", required: ["op", "value"], properties: { op: { type: "string" }, value: { type: "number" } } },
  Sum: { type: "object", required: ["op", "left", "right"], properties: { op: { type: "string" }, left: ref("Expr"), right: ref("Expr") } },
  Expr: { oneOf: [ref("Literal"), ref("Sum")], discriminator: { propertyName: "op" } },
  Folder: { type: "object", required: ["name", "files"], properties: { name: { type: "string" }, files: { type: "array", items: ref("File") } } },
  File: { type: "object", required: ["name", "folder"], properties: { name: { type: "string" }, folder: ref("Folder") } },
  Forever: { type: "object", required: ["next"], properties: { next: ref("Forever") } },
  Json: { oneOf: [{ type: "string" }, { type: "array", items: ref("Json") }, { type: "object", additionalProperties: ref("Json") }] },
};

const PLACES: Readonly<Record<string, (schema: unknown) => Record<string, unknown>>> = {
  "query parameter": (schema) => ({ parameters: [{ name: "q", in: "query", schema }] }),
  "path parameter": (schema) => ({ parameters: [{ name: "p", in: "path", required: true, schema }] }),
  "header parameter": (schema) => ({ parameters: [{ name: "X-H", in: "header", schema }] }),
  "request body": (schema) => ({ requestBody: { content: { "application/json": { schema } } } }),
  "response body": (schema) => ({ responses: ok(schema) }),
  "list response": (schema) => ({ responses: ok({ type: "array", items: schema }) }),
  "map response": (schema) => ({ responses: ok({ type: "object", additionalProperties: schema }) }),
  "model field": (schema) => ({ responses: ok({ type: "object", properties: { field: schema, items: { type: "array", items: schema }, values: { type: "object", additionalProperties: schema } } }) }),
  "error body": (schema) => ({ responses: { ...ok({ type: "string" }), "400": { description: "bad", content: { "application/json": { schema } } } } }),
  "event data": (schema) => ({ responses: { "200": { description: "s", content: { "text/event-stream": { itemSchema: { properties: { data: schema } } } } } } }),
};

for (const [place, wrap] of Object.entries(PLACES)) {
  test(`every construct in a ${place} imports to a definition the IR accepts`, async () => {
    for (const [name, schema] of Object.entries(CONSTRUCTS)) {
      const path = place === "path parameter" ? "/x/{p}" : "/x";
      const result = importOpenApi({
        openapi: "3.0.3",
        info: { title: "matrix" },
        servers: [{ url: "https://api.test" }],
        paths: { [path]: { post: { operationId: "op", responses: ok({ type: "string" }), ...wrap(schema) } } },
        components: { schemas: COMPONENTS },
      });
      try {
        await load(result.source);
      } catch (error: unknown) {
        throw new Error(`${name} in a ${place}: ${error instanceof Error ? error.message : String(error)}\n${result.source}`);
      }
    }
  });
}

test("an allOf of one nullable component keeps it nullable", async () => {
  const schemas = { Maybe: { nullable: true, type: "object", properties: { id: { type: "string" } } } };
  const result = importOpenApi(document({ "/x": { get: { operationId: "op", responses: ok({ allOf: [ref("Maybe")] }) } } }, schemas));
  const ir = await load(result.source);

  assert.equal(ir.operations[0]?.returnsNullable, true);
});

test("a discriminated union whose variants are not object models keeps the ones that are and reports the rest", async () => {
  // Found by importing api.github.com: a variant that is a union itself, a plain type, or refers back to the union.
  const schemas = {
    Shape: { oneOf: [ref("Circle"), ref("Nested"), ref("Plain"), ref("Shape")], discriminator: { propertyName: "kind" } },
    Circle: { type: "object", required: ["kind"], properties: { kind: { type: "string" }, radius: { type: "number" } } },
    Nested: { oneOf: [ref("Circle")], discriminator: { propertyName: "kind" } },
    Plain: { type: "string" },
    OnlyUnions: { oneOf: [ref("Nested")], discriminator: { propertyName: "kind" } },
  };
  const result = importOpenApi(
    document({ "/shape": { get: { operationId: "shape", responses: ok(ref("Shape")) } }, "/only": { get: { operationId: "only", responses: ok(ref("OnlyUnions")) } } }, schemas),
  );
  const ir = await load(result.source);

  assert.deepEqual(ir.operations.map((operation) => operation.name), ["shape", "only"]);
  assert.match(result.source, /union\("Shape", "kind", \{ Circle: Circle \}\)/);
  assert.ok(codes(result).filter((code) => code === "union-variant-not-ref").length >= 3);
  assert.ok(codes(result).includes("union-approximated"));
});

test("an operation whose only described response is default answers on it", async () => {
  const result = importOpenApi(document({ "/x": { post: { operationId: "make", responses: { default: { description: "ok", content: { "application/json": { schema: { type: "string" } } } } } } } }));
  const ir = await load(result.source);

  assert.deepEqual(ir.operations[0]?.returns, { kind: "primitive", name: "string" });
  assert.equal(codes(result).some((code) => code.startsWith("error-range")), false);
});
