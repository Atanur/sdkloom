// The type system of issue #30 in the importer: date, uuid, bytes and unknown, recursion with t.lazy(), and oneOf
// without a discriminator over models. Every definition the importer writes here is loaded and extracted to an IR.

import { test } from "node:test";
import assert from "node:assert/strict";
import { importOpenApi, type ImportResult } from "@sdkloom/openapi";
import { load } from "./support.ts";

const ref = (name: string): { $ref: string } => ({ $ref: `#/components/schemas/${name}` });
const ok = (schema: unknown): Record<string, unknown> => ({ "200": { description: "ok", content: { "application/json": { schema } } } });
const body = (schema: unknown): Record<string, unknown> => ({ content: { "application/json": { schema } } });

function api(paths: Record<string, unknown>, schemas: Record<string, unknown> = {}): ImportResult {
  return importOpenApi({ openapi: "3.0.3", info: { title: "types" }, servers: [{ url: "https://api.test" }], paths, components: { schemas } });
}

/** One POST operation per component, taking and returning it, so every component is declared. */
function roundTrip(schemas: Record<string, unknown>, names = Object.keys(schemas)): ImportResult {
  const paths = Object.fromEntries(names.map((name) => [`/${name}`, { post: { operationId: `op${name}`, requestBody: body(ref(name)), responses: ok(ref(name)) } }]));
  return api(paths, schemas);
}

const codes = (result: ImportResult): string[] => result.diagnostics.map((diagnostic) => diagnostic.code);
const named = (ir: Awaited<ReturnType<typeof load>>, name: string) => ir.types.find((type) => type.name === name);

test("format date and uuid are t.date() and t.uuid(); date-time stays t.datetime()", async () => {
  const result = api(
    {
      "/things/{id}": {
        get: {
          operationId: "getThing",
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } },
            { name: "since", in: "query", schema: { type: "string", format: "date" } },
            { name: "at", in: "query", schema: { type: "string", format: "date-time" } },
          ],
          responses: ok(ref("Thing")),
        },
      },
    },
    { Thing: { type: "object", required: ["day"], properties: { day: { type: "string", format: "date" }, id: { type: "string", format: "uuid" }, at: { type: "string", format: "date-time" } } } },
  );
  const ir = await load(result.source);

  assert.match(result.source, /day: t\.date\(\), id: t\.optional\(t\.uuid\(\)\), at: t\.optional\(t\.datetime\(\)\)/);
  assert.match(result.source, /path: \{ id: t\.uuid\(\) \}, query: \{ since: t\.optional\(t\.date\(\)\), at: t\.optional\(t\.datetime\(\)\) \}/);
  assert.deepEqual(ir.operations[0]?.params.map((param) => [param.name, param.type]), [
    ["id", { kind: "primitive", name: "uuid" }],
    ["since", { kind: "primitive", name: "date" }],
    ["at", { kind: "primitive", name: "datetime" }],
  ]);
});

test("date and uuid stay strings where the IR allows only plain scalars: response headers and form fields", async () => {
  const result = api({
    "/login": {
      post: {
        operationId: "login",
        requestBody: { content: { "application/x-www-form-urlencoded": { schema: { type: "object", required: ["born", "id"], properties: { born: { type: "string", format: "date" }, id: { type: "string", format: "uuid" }, at: { type: "string", format: "date-time" } } } } } },
        responses: {
          "200": {
            description: "ok",
            headers: { "X-Day": { schema: { type: "string", format: "date" } }, "X-Id": { schema: { type: "string", format: "uuid" } } },
            content: { "application/json": { schema: { type: "object", properties: { ok: { type: "boolean" } } } } },
          },
        },
      },
    },
  });
  await load(result.source);

  assert.match(result.source, /form: LoginRequest/);
  assert.match(result.source, /model\("LoginRequest", \{ born: t\.string\(\), id: t\.string\(\), at: t\.optional\(t\.datetime\(\)\) \}\)/);
  assert.match(result.source, /responseHeaders: \{ xDay: t\.optional\(t\.wire\("X-Day", t\.string\(\)\)\), xId: t\.optional\(t\.wire\("X-Id", t\.string\(\)\)\) \}/);
});

test("format byte is t.bytes() in a model field, a list and a map, and a string where JSON cannot hold bytes", async () => {
  const result = api(
    {
      "/blobs": {
        post: {
          operationId: "putBlob",
          parameters: [{ name: "digest", in: "query", schema: { type: "string", format: "byte" } }],
          requestBody: body({ type: "string", format: "byte" }),
          responses: ok({ type: "object", properties: { data: { type: "string", format: "byte" }, parts: { type: "array", items: { type: "string", format: "byte" } }, byName: { type: "object", additionalProperties: { type: "string", format: "byte" } }, maybe: { type: "string", format: "byte", nullable: true } } }),
        },
      },
      "/blobs/list": { get: { operationId: "listBlobs", responses: ok({ type: "array", items: { type: "string", format: "byte" } }) } },
    },
  );
  const ir = await load(result.source);

  assert.match(result.source, /data: t\.optional\(t\.bytes\(\)\), parts: t\.optional\(t\.list\(t\.bytes\(\)\)\), byName: t\.optional\(t\.map\(t\.bytes\(\)\)\), maybe: t\.optional\(t\.nullable\(t\.bytes\(\)\)\)/);
  // A whole body or result is a string (a binary body is raw octets, not base64), and a parameter is a string.
  assert.match(result.source, /query: \{ digest: t\.optional\(t\.string\(\)\) \}/);
  assert.match(result.source, /body: t\.string\(\)/);
  assert.deepEqual(ir.operations.find((operation) => operation.name === "listBlobs")?.returns, { kind: "list", item: { kind: "primitive", name: "bytes" } });
  assert.deepEqual(codes(result), []);
});

test("format binary keeps its behaviour: bytes as a whole body or result, a warned string inside a model", async () => {
  const result = api(
    {
      "/files": {
        post: {
          operationId: "upload",
          requestBody: { content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } } },
          responses: ok({ type: "object", properties: { file: { type: "string", format: "binary" } } }),
        },
      },
      "/raw": { get: { operationId: "raw", responses: { "200": { description: "ok", content: { "image/png": { schema: { type: "string", format: "binary" } } } } } } },
    },
  );
  const ir = await load(result.source);

  assert.match(result.source, /file: t\.optional\(t\.string\(\)\)/);
  assert.deepEqual(codes(result), ["binary-in-model"]);
  assert.deepEqual(ir.operations.find((operation) => operation.name === "upload")?.body, { kind: "primitive", name: "bytes" });
  assert.deepEqual(ir.operations.find((operation) => operation.name === "raw")?.returns, { kind: "primitive", name: "bytes" });
});

test("a schema without a type is t.unknown(), a free-form object is a map of unknown, and neither is reported", async () => {
  const result = api(
    {
      "/raw": { post: { operationId: "raw", requestBody: body({}), responses: ok(true) } },
      "/values": { get: { operationId: "values", responses: ok({ type: "array", items: {} }) } },
      "/doc": { get: { operationId: "doc", responses: ok({ $ref: "#/components/schemas/Doc" }) } },
    },
    {
      Doc: {
        type: "object",
        required: ["data"],
        properties: {
          data: { description: "Anything" },
          maybe: { nullable: true },
          free: { type: "object" },
          open: { type: "object", additionalProperties: true },
          any: { type: "object", additionalProperties: {} },
          list: { type: "array", items: {} },
          shut: { type: "object", additionalProperties: false },
        },
      },
    },
  );
  const ir = await load(result.source);

  // An unknown field accepts null too, so it is t.nullable(t.unknown()).
  assert.match(result.source, /data: t\.nullable\(t\.unknown\(\{ doc: "Anything" \}\)\), maybe: t\.optional\(t\.nullable\(t\.unknown\(\)\)\)/);
  assert.match(result.source, /free: t\.optional\(t\.map\(t\.unknown\(\)\)\), open: t\.optional\(t\.map\(t\.unknown\(\)\)\), any: t\.optional\(t\.map\(t\.unknown\(\)\)\)/);
  assert.match(result.source, /list: t\.optional\(t\.list\(t\.unknown\(\)\)\)/);
  assert.match(result.source, /body: t\.unknown\(\), returns: t\.unknown\(\)/);
  assert.match(result.source, /returns: t\.list\(t\.unknown\(\)\)/);
  assert.deepEqual(ir.operations.find((operation) => operation.name === "raw")?.body, { kind: "primitive", name: "unknown" });
  assert.deepEqual(codes(result), []);
});

test("a schema that is missing altogether is t.unknown() with a warning, and a parameter without a type stays a string", async () => {
  const result = api({
    "/x": {
      get: {
        operationId: "x",
        parameters: [{ name: "q", in: "query", schema: {} }],
        responses: { "200": { description: "ok", content: { "application/json": {} } } },
      },
    },
  });
  const ir = await load(result.source);

  assert.match(result.source, /query: \{ q: t\.optional\(t\.string\(\)\) \}, returns: t\.unknown\(\)/);
  assert.deepEqual(codes(result), ["parameter-type-approximated", "schema-missing"]);
  assert.deepEqual(ir.operations[0]?.returns, { kind: "primitive", name: "unknown" });
});

test("a model that refers to itself uses t.lazy() and an explicit type; the definition extracts to a recursive IR", async () => {
  const result = roundTrip({
    Tree: { type: "object", required: ["label", "children"], properties: { label: { type: "string" }, children: { type: "array", items: ref("Tree") }, parent: { ...ref("Tree"), nullable: true }, next: ref("Tree") } },
  });
  const ir = await load(result.source);

  assert.match(result.source, /import \{ [^}]*type ModelType[^}]* \} from "@sdkloom\/core";/);
  assert.match(result.source, /const Tree: ModelType<unknown> = model\("Tree", \{ label: t\.string\(\), children: t\.list\(t\.lazy\(\(\) => Tree\)\), parent: t\.optional\(t\.nullable\(t\.lazy\(\(\) => Tree\)\)\), next: t\.optional\(t\.lazy\(\(\) => Tree\)\) \}\)/);
  assert.deepEqual(codes(result), []);
  const tree = named(ir, "Tree")?.type;
  assert.ok(tree?.kind === "object");
  assert.deepEqual(tree.fields.map((field) => [field.name, field.type, field.optional, field.nullable]), [
    ["label", { kind: "primitive", name: "string" }, false, false],
    ["children", { kind: "list", item: { kind: "ref", name: "Tree" } }, false, false],
    ["parent", { kind: "ref", name: "Tree" }, true, true],
    ["next", { kind: "ref", name: "Tree" }, true, false],
  ]);
});

test("mutually recursive models: the constant that closes the cycle is typed, the other is not", async () => {
  const result = roundTrip({
    Folder: { type: "object", required: ["name", "files"], properties: { name: { type: "string" }, files: { type: "array", items: ref("File") } } },
    File: { type: "object", required: ["name", "folder"], properties: { name: { type: "string" }, folder: ref("Folder") } },
  });
  const ir = await load(result.source);

  assert.match(result.source, /const File = model\("File", \{ name: t\.string\(\), folder: t\.lazy\(\(\) => Folder\) \}\)/);
  assert.match(result.source, /const Folder: ModelType<unknown> = model\("Folder", \{ name: t\.string\(\), files: t\.list\(File\) \}\)/);
  assert.deepEqual(codes(result), []);
  assert.deepEqual(ir.types.map((type) => type.name).sort(), ["File", "Folder"]);
});

test("a discriminated union in a cycle: the union comes after its variants and is the typed constant", async () => {
  const schemas = {
    Expr: { oneOf: [ref("Literal"), ref("Sum")], discriminator: { propertyName: "op" } },
    Literal: { type: "object", required: ["op", "value"], properties: { op: { type: "string" }, value: { type: "number" } } },
    Sum: { type: "object", required: ["op", "left", "right"], properties: { op: { type: "string" }, left: ref("Expr"), right: ref("Expr") } },
  };
  for (const names of [["Expr"], ["Sum"], ["Literal", "Sum"]]) {
    const result = roundTrip(schemas, names);
    const ir = await load(result.source);

    assert.match(result.source, /const Sum = model\("Sum", \{ left: t\.lazy\(\(\) => Expr\), right: t\.lazy\(\(\) => Expr\) \}\)/, names.join());
    assert.match(result.source, /const Expr: Type<unknown> = union\("Expr", "op", \{ Literal: Literal, Sum: Sum \}\)/, names.join());
    assert.deepEqual(codes(result), [], names.join());
    assert.equal(named(ir, "Expr")?.type.kind, "union");
  }
});

test("a union variant that holds the union and is the first one read still gets a union declared after it", async () => {
  const result = roundTrip(
    {
      Pet: { oneOf: [ref("Dog"), ref("Cat")], discriminator: { propertyName: "kind" } },
      Dog: { type: "object", required: ["kind"], properties: { kind: { type: "string" }, friend: ref("Pet") } },
      Cat: { type: "object", required: ["kind"], properties: { kind: { type: "string" } } },
    },
    ["Dog"],
  );
  const ir = await load(result.source);

  assert.ok(result.source.indexOf("const Dog") < result.source.indexOf("const Pet"));
  assert.match(result.source, /const Dog = model\("Dog", \{ friend: t\.optional\(t\.lazy\(\(\) => Pet\)\) \}\)/);
  assert.match(result.source, /const Pet: Type<unknown> = union\("Pet", "kind", \{ Dog: Dog, Cat: Cat \}\)/);
  assert.deepEqual(codes(result), []);
  assert.equal(named(ir, "Pet")?.type.kind, "union");
});

test("a recursive oneOf over models: Clause is a named oneOf and Group holds a list of it", async () => {
  const result = roundTrip({
    Clause: { oneOf: [ref("Condition"), ref("Group")] },
    Condition: { type: "object", required: ["field", "equals"], properties: { field: { type: "string" }, equals: { type: "string" } } },
    Group: { type: "object", required: ["op", "clauses"], properties: { op: { type: "string", enum: ["and", "or"] }, clauses: { type: "array", items: ref("Clause") } } },
  });
  const ir = await load(result.source);

  assert.match(result.source, /const Clause: Type<unknown> = t\.oneOf\(Condition, Group, \{ name: "Clause" \}\)/);
  assert.match(result.source, /clauses: t\.list\(t\.lazy\(\(\) => Clause\)\)/);
  assert.deepEqual(codes(result), []);
  assert.equal(named(ir, "Clause")?.type.kind, "oneOf");
});

test("a oneOf that contains itself with no model between cannot be read by the definition: it is cut and reported", async () => {
  const result = roundTrip({ Json: { oneOf: [{ type: "string" }, { type: "array", items: ref("Json") }, { type: "object", additionalProperties: ref("Json") }] } });
  await load(result.source);

  assert.match(result.source, /t\.oneOf\(t\.string\(\), t\.list\(t\.map\(t\.string\(\)\)\), t\.map\(t\.map\(t\.string\(\)\)\), \{ name: "Json" \}\)/);
  assert.deepEqual(codes(result), ["recursive-schema", "recursive-schema"]);
  assert.match(result.diagnostics[0]?.message ?? "", /oneOf that contains itself with no model in between/);
});

test("a cycle of required, non-null properties has no finite value: only that reference is cut, with a warning", async () => {
  const result = roundTrip({
    Forever: { type: "object", required: ["next"], properties: { next: ref("Forever") } },
    A: { type: "object", required: ["b"], properties: { b: ref("B") } },
    B: { type: "object", required: ["a"], properties: { a: ref("A") } },
    Mixed: { type: "object", required: ["id"], properties: { id: { type: "string" }, loop: ref("Mixed"), up: { ...ref("Mixed"), nullable: true } } },
  });
  const ir = await load(result.source);

  assert.match(result.source, /const Forever = model\("Forever", \{ next: t\.map\(t\.string\(\)\) \}\)/);
  assert.match(result.source, /const Mixed: ModelType<unknown> = model\("Mixed", \{ id: t\.string\(\), loop: t\.optional\(t\.lazy\(\(\) => Mixed\)\), up: t\.optional\(t\.nullable\(t\.lazy\(\(\) => Mixed\)\)\) \}\)/);
  // A and B: the reference that closes the cycle is the one cut, the rest stays typed.
  assert.match(result.source, /const B = model\("B", \{ a: t\.map\(t\.string\(\)\) \}\)/);
  assert.match(result.source, /const A = model\("A", \{ b: B \}\)/);
  assert.deepEqual(codes(result), ["recursive-schema", "recursive-schema"]);
  assert.ok(result.diagnostics.every((diagnostic) => diagnostic.lossy && /no finite value/.test(diagnostic.message)));
  assert.equal(ir.types.length, 4);
});

test("a recursive model that is read and written is declared once per direction, each with its own lazy reference", async () => {
  const result = roundTrip({ Node: { type: "object", required: ["id"], properties: { id: { type: "string", readOnly: true }, secret: { type: "string", writeOnly: true }, child: ref("Node") } } });
  const ir = await load(result.source);

  assert.match(result.source, /const Node: ModelType<unknown> = model\("Node", \{ id: t\.string\(\), child: t\.optional\(t\.lazy\(\(\) => Node\)\) \}\)/);
  assert.match(result.source, /const NodeInput: ModelType<unknown> = model\("NodeInput", \{ secret: t\.optional\(t\.string\(\)\), child: t\.optional\(t\.lazy\(\(\) => NodeInput\)\) \}\)/);
  assert.deepEqual(ir.types.map((type) => type.name).sort(), ["Node", "NodeInput"]);
});

test("a oneOf of models without a discriminator becomes t.oneOf, with the more required fields first", async () => {
  const result = api(
    { "/m": { get: { operationId: "m", responses: ok({ type: "object", properties: { pet: { oneOf: [ref("Cat"), ref("Dog")] }, mixed: { anyOf: [ref("Cat"), { type: "string" }, ref("Dog")] } } }) } } },
    {
      Cat: { type: "object", required: ["kind"], properties: { kind: { type: "string" }, name: { type: "string" } } },
      Dog: { type: "object", required: ["kind", "bark"], properties: { kind: { type: "string" }, bark: { type: "boolean" } } },
    },
  );
  const ir = await load(result.source);

  // Dog requires kind and bark, Cat only kind: Cat listed first would hide Dog, so Dog comes first.
  assert.match(result.source, /pet: t\.optional\(t\.oneOf\(Dog, Cat\)\), mixed: t\.optional\(t\.oneOf\(Dog, t\.string\(\), Cat\)\)/);
  assert.deepEqual(codes(result), []);
  const pet = ir.types.find((type) => type.type.kind === "oneOf" && type.name === "DogOrCat");
  assert.ok(pet?.type.kind === "oneOf");
  assert.deepEqual(pet.type.variants, [{ kind: "ref", name: "Dog" }, { kind: "ref", name: "Cat" }]);
});

test("options a oneOf cannot tell apart keep the fallback and its warning", async () => {
  const result = api(
    { "/m": { get: { operationId: "m", responses: ok({ type: "object", properties: { same: { oneOf: [ref("A"), ref("B")] }, map: { oneOf: [ref("A"), { type: "object", additionalProperties: { type: "string" } }] }, free: { oneOf: [{ type: "string" }, {}] } } }) } } },
    {
      A: { type: "object", required: ["id"], properties: { id: { type: "string" }, a: { type: "string" } } },
      B: { type: "object", required: ["id"], properties: { id: { type: "string" }, b: { type: "string" } } },
    },
  );
  const ir = await load(result.source);

  assert.match(result.source, /same: t\.optional\(A\), map: t\.optional\(A\), free: t\.optional\(t\.string\(\)\)/);
  assert.deepEqual(codes(result), ["union-approximated", "union-approximated", "union-approximated"]);
  assert.equal(ir.types.some((type) => type.type.kind === "oneOf"), false);
});

test("a oneOf is an operation body, a result, and the items of a list there", async () => {
  const result = api(
    {
      "/search": { post: { operationId: "search", requestBody: body(ref("Clause")), responses: ok(ref("Clause")) } },
      "/search/many": { post: { operationId: "searchMany", requestBody: body({ type: "array", items: ref("Clause") }), responses: ok({ type: "array", items: ref("Clause") }) } },
      "/me": { get: { operationId: "whoami", responses: ok({ oneOf: [ref("User"), ref("Team"), { type: "string" }] }) } },
      "/ev": { get: { operationId: "events", responses: { "200": { description: "s", content: { "text/event-stream": { itemSchema: { properties: { data: ref("Clause") } } } } } } } },
      "/err": { get: { operationId: "failing", responses: { ...ok({ type: "string" }), "400": { description: "bad", content: { "application/json": { schema: ref("Clause") } } } } } },
    },
    {
      Clause: { oneOf: [ref("Condition"), ref("Group")] },
      Condition: { type: "object", required: ["field"], properties: { field: { type: "string" } } },
      Group: { type: "object", required: ["op", "clauses"], properties: { op: { type: "string" }, clauses: { type: "array", items: ref("Clause") } } },
      User: { type: "object", required: ["id", "email"], properties: { id: { type: "string" }, email: { type: "string" } } },
      Team: { type: "object", required: ["id", "members"], properties: { id: { type: "string" }, members: { type: "array", items: { type: "string" } } } },
    },
  );
  const ir = await load(result.source);
  const operation = (name: string) => ir.operations.find((entry) => entry.name === name);

  assert.match(result.source, /search: post\("\/search", \{ body: Clause, returns: Clause \}\)/);
  assert.match(result.source, /searchMany: post\("\/search\/many", \{ body: t\.list\(Clause\), returns: t\.list\(Clause\) \}\)/);
  assert.match(result.source, /whoami: get\("\/me", \{ returns: t\.oneOf\(User, Team, t\.string\(\)\) \}\)/);
  assert.deepEqual(operation("search")?.body, { kind: "ref", name: "Clause" });
  assert.deepEqual(operation("searchMany")?.returns, { kind: "list", item: { kind: "ref", name: "Clause" } });
  assert.equal(named(ir, "UserOrTeamOrString")?.type.kind, "oneOf");
  // An event or an error body cannot be a oneOf: the first option is used there, and it is said.
  assert.match(result.source, /events: Condition/);
  assert.deepEqual(operation("failing")?.errors?.map((error) => [error.status, error.type]), [[400, { kind: "ref", name: "Condition" }]]);
  assert.deepEqual(codes(result), ["union-approximated"]);
});

test("a nullable oneOf result is a nullable result", async () => {
  const result = api(
    { "/me": { get: { operationId: "whoami", responses: ok({ oneOf: [ref("User"), { type: "string" }], nullable: true }) } } },
    { User: { type: "object", required: ["id"], properties: { id: { type: "string" } } } },
  );
  const ir = await load(result.source);

  assert.match(result.source, /returns: t\.nullable\(t\.oneOf\(User, t\.string\(\)\)\)/);
  assert.equal(ir.operations[0]?.returnsNullable, true);
});
