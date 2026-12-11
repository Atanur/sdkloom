import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { extract, type SdkDef } from "@sdkloom/core";
import { importOpenApi, OpenApiError } from "@sdkloom/openapi";
import { camel, key, parameterName, pascal, unique } from "../src/names.ts";

const SHOP = JSON.parse(readFileSync(join(import.meta.dirname, "..", "..", "..", "examples", "openapi-shop", "openapi.json"), "utf8")) as unknown;

/** Saves an imported definition next to the tests (so @sdkloom/core resolves) and loads it as a definition. */
async function load(source: string): Promise<ReturnType<typeof extract>["ir"]> {
  const dir = mkdtempSync(join(import.meta.dirname, ".import-"));
  try {
    const file = join(dir, "index.ts");
    writeFileSync(file, source);
    const module = (await import(pathToFileURL(file).href)) as { readonly default: SdkDef };
    return extract(module.default).ir;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function document(paths: Record<string, unknown>, schemas: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): unknown {
  return { openapi: "3.0.3", info: { title: "test api" }, servers: [{ url: "https://api.test" }], paths, components: { schemas }, ...extra };
}

const ok = (schema: unknown): Record<string, unknown> => ({ "200": { description: "ok", content: { "application/json": { schema } } } });

test("the shop document imports to a definition that sdkloom accepts", async () => {
  const { source, warnings } = importOpenApi(SHOP);
  const ir = await load(source);

  assert.equal(ir.name, "Shop");
  assert.deepEqual(ir.operations.map((operation) => operation.name).sort(), ["archiveProduct", "createProduct", "getProduct", "getProductImage", "listProducts", "uploadProductImage", "watchOrders"]);
  assert.match(source, /production: "https:\/\/eu\.shop\.example\.com\/v2", sandbox:/);
  assert.match(source, /\/\/ Security scheme token: run `sdkloom recipe add bearer`/);
  assert.match(source, /union\("PaymentMethod", "kind", \{ card: Card, bank_transfer: BankTransfer \}\)/);
  assert.match(source, /const Card = model\("Card", \{ last4: t\.string\(\) \}\)/);
  assert.match(source, /discount: t\.optional\(t\.nullable\(t\.number\(\)\)\)/);
  assert.match(source, /detail: t\.optional\(t\.nullable\(t\.string\(\)\)\)/);
  assert.match(source, /xRequestId: t\.optional\(t\.wire\("x-request-id", t\.string\(\)\)\)/);
  assert.match(source, /errors: \{ 422: \{ name: "UnprocessableEntity", type: Problem \} \}/);
  assert.match(source, /deprecated: "Deprecated in the OpenAPI document\."/);
  assert.match(source, /returns: t\.bytes\(\)/);
  assert.match(source, /body: t\.multipart\(\{ file: part\.file\(\{ optional: true \}\) \}\)/);
  assert.match(source, /events: OrderEvent/);
  assert.match(source, /^import \{ del, get, model, part, post, sdk, t, union, type ModelType \} from "@sdkloom\/core";$/m);
  assert.equal(warnings.length, 2);
  assert.match(source, /const Category: ModelType<unknown> = model\("Category", \{ slug: t\.string\(\), parent: t\.optional\(t\.lazy\(\(\) => Category\)\) \}\)/);
  assert.ok(warnings.some((warning) => /cookie parameter session/.test(warning)));
  assert.ok(warnings.some((warning) => /TRACE \/health/.test(warning)));
});

test("only OpenAPI 3.0 and 3.1 JSON objects are accepted", () => {
  assert.throws(() => importOpenApi([]), (error: unknown) => error instanceof OpenApiError && /a JSON object/.test(error.message));
  assert.throws(() => importOpenApi({ swagger: "2.0" }), /only OpenAPI 3\.0 and 3\.1 are supported; this document says "2\.0"/);
  assert.throws(() => importOpenApi({ openapi: "4.0.0" }), /says "4\.0\.0"/);
});

test("operations without an operationId are named from the method and path, and names stay unique", async () => {
  const { source, warnings } = importOpenApi(
    document({
      "/pets/{petId}": { get: { responses: ok({ type: "string" }) }, put: { operationId: "get-pets-by-pet-id", responses: {} }, patch: { operationId: "getPetsByPetId", responses: {} } },
    }),
  );
  const ir = await load(source);

  assert.deepEqual(ir.operations.map((operation) => operation.name), ["getPetsByPetId", "getPetsByPetId2", "getPetsByPetId3"]);
  assert.deepEqual(warnings.filter((warning) => /petId is not declared/.test(warning)).length, 3);
  assert.match(source, /patch\(/);
  assert.match(source, /put\(/);
});

test("schemas: refs, enums, maps, lists, nullable anyOf, and fallbacks with warnings", async () => {
  const schemas = {
    Tag: { type: "string", description: "A tag." },
    Size: { type: "integer", enum: [1, 2] },
    Free: { type: "object" },
    Owner: { anyOf: [{ $ref: "#/components/schemas/Person" }, { type: "null" }] },
    Person: { type: "object", title: "A person", required: ["name"], properties: { name: { type: "string" }, photo: { type: "string", format: "binary" } } },
    Choice: { oneOf: [{ type: "integer" }, { type: "number" }] },
    Thing: {
      type: "object",
      properties: {
        tag: { $ref: "#/components/schemas/Tag" },
        size: { $ref: "#/components/schemas/Size" },
        free: { $ref: "#/components/schemas/Free" },
        owner: { $ref: "#/components/schemas/Owner" },
        choice: { $ref: "#/components/schemas/Choice" },
        missing: { $ref: "#/components/schemas/Nope" },
        remote: { $ref: "other.json#/Thing" },
        counts: { type: "object", additionalProperties: { type: "integer" } },
        flags: { type: "array", items: { type: "boolean" }, description: "Flags." },
        when: { type: "string", format: "date-time" },
        odd: { type: "file" },
        inline: { type: "object", properties: { a: { type: "number" } } },
        anything: {},
        none: null,
      },
    },
  };
  const { source, warnings } = importOpenApi(document({ "/things": { get: { responses: ok({ $ref: "#/components/schemas/Thing" }) } } }, schemas));
  const ir = await load(source);

  assert.deepEqual(ir.operations.map((operation) => operation.name), ["getThings"]);
  assert.match(source, /tag: t\.optional\(t\.string\(\{ doc: "A tag\." \}\)\)/);
  assert.match(source, /size: t\.optional\(t\.int\(\)\)/);
  assert.match(source, /owner: t\.optional\(t\.nullable\(Person\)\)/);
  assert.match(source, /model\("Person", \{ name: t\.string\(\), photo: t\.optional\(t\.string\(\)\) \}, \{ doc: "A person" \}\)/);
  assert.match(source, /counts: t\.optional\(t\.map\(t\.int\(\)\)\)/);
  assert.match(source, /flags: t\.optional\(t\.list\(t\.bool\(\), \{ doc: "Flags\." \}\)\)/);
  assert.match(source, /when: t\.optional\(t\.datetime\(\)\)/);
  assert.match(source, /const ThingInline = model\("ThingInline", \{ a: t\.optional\(t\.number\(\)\) \}\)/);
  for (const pattern of [/only string enums/, /binary data inside a model/, /oneOf\/anyOf without a discriminator/, /Nope does not exist/, /other\.json#\/Thing is not a component schema/, /unsupported type "file"/, /ThingNone: no schema; used t\.unknown\(\)/]) {
    assert.ok(warnings.some((warning) => pattern.test(warning)), `${String(pattern)} in ${warnings.join("; ")}`);
  }
});

test("bodies, responses, errors, parameters and security schemes", async () => {
  const doc = document(
    {
      "/files/{name}": {
        parameters: [{ $ref: "#/components/parameters/Name" }],
        put: {
          parameters: [{ name: "X-Trace", in: "header", required: true, schema: { type: "string" } }, { name: "mode", in: "matrix", schema: { type: "string" } }],
          requestBody: { content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } } },
          responses: { "201": { description: "made", content: { "text/plain": { schema: { type: "string" } } } }, "409": { description: "taken" }, "418": { $ref: "#/components/responses/Teapot" } },
        },
        post: {
          requestBody: { $ref: "#/components/requestBodies/Note" },
          responses: { "200": { description: "events", content: { "text/event-stream": { schema: { type: "string" } } } } },
        },
        delete: { requestBody: { content: {} }, responses: { default: { description: "x" } } },
      },
      "/bad": { $ref: "#/components/pathItems/Missing" },
    },
    {},
    {
      servers: [{ url: "https://one.test", description: "Main API" }, { url: "https://two.test" }, { url: "https://{v}.test", description: "Main API", variables: {} }],
      info: { title: "files", description: "Files API." },
    },
  );
  const components = (doc as { components: Record<string, unknown> }).components;
  components["parameters"] = { Name: { name: "name", in: "path", schema: { type: "string" }, description: "File name." } };
  components["requestBodies"] = { Note: { content: { "application/merge-patch+json": { schema: { type: "object", properties: { text: { type: "string" } } } } } } };
  components["responses"] = { Teapot: { description: "tea", content: { "application/json": { schema: { type: "object", properties: { reason: { type: "string" } } } } } } };
  components["securitySchemes"] = {
    key: { type: "apiKey", in: "header", name: "X-API-Key" },
    basicAuth: { type: "http", scheme: "basic" },
    oauth: { type: "oauth2", flows: { clientCredentials: { tokenUrl: "https://auth.test/token", scopes: {} } } },
    cookie: { type: "apiKey", in: "cookie", name: "sid" },
    broken: { $ref: "#/components/securitySchemes/none" },
  };
  const { source, warnings } = importOpenApi(doc);
  const ir = await load(source);

  assert.equal(ir.doc, "Files API.");
  assert.match(source, /servers: \{ mainAPI: "https:\/\/one\.test", server2: "https:\/\/two\.test", mainAPI2: "https:\/\/\{v\}\.test" \}/);
  assert.match(source, /path: \{ name: t\.string\(\{ doc: "File name\." \}\) \}, headers: \{ xTrace: t\.wire\("x-trace", t\.string\(\)\) \}, body: t\.bytes\(\), returns: t\.string\(\), accept: "text\/plain", errors: \{ 409: "Conflict", 418: \{ name: "Http418", type: PutFilesByNameError418 \} \}/);
  assert.match(source, /body: PostFilesByNameRequest, contentType: "application\/merge-patch\+json", events: t\.string\(\)/);
  assert.match(source, /deleteFilesByName: del\("\/files\/\{name\}", \{ path: \{ name: t\.string\(\{ doc: "File name\." \}\) \} \}\)/);
  assert.match(source, /recipe add apiKeyHeader` and add it to `use` with apiKeyHeader: "x-api-key"\./);
  assert.match(source, /recipe add basic`/);
  assert.match(source, /recipe add oauthClientCredentials`/);
  assert.ok(warnings.some((warning) => /security scheme cookie \(apiKey\) has no recipe/.test(warning)));
});

test("a document without servers gets a placeholder server and a warning", async () => {
  const { source, warnings } = importOpenApi({ openapi: "3.1.0", paths: { "/ping": { get: { responses: {} } } } });
  const ir = await load(source);

  assert.equal(ir.name, "Api");
  assert.match(source, /production: "https:\/\/api\.example\.com"/);
  assert.deepEqual(warnings, ["no servers; added production at https://api.example.com, change it"]);
  assert.match(source, /^import \{ get, sdk \} from "@sdkloom\/core";$/m);
});

test("a component with properties and a oneOf without a discriminator imports as a model instead of crashing", async () => {
  const schemas = {
    Value: {
      type: "object",
      properties: { id: { type: "string" } },
      oneOf: [
        { type: "object", properties: { a: { type: "string" } } },
        { type: "object", properties: { b: { type: "string" } } },
      ],
    },
  };
  const { source, warnings } = importOpenApi(document({ "/value": { get: { responses: ok({ $ref: "#/components/schemas/Value" }) } } }, schemas));
  const ir = await load(source);

  assert.deepEqual(ir.operations.map((operation) => operation.name), ["getValue"]);
  assert.match(source, /const Value = model\("Value", \{ id: t\.optional\(t\.string\(\)\) \}\)/);
  assert.ok(warnings.some((warning) => /Value: oneOf\/anyOf without a discriminator/.test(warning)), warnings.join("; "));
});

test("a relative server URL is put on a placeholder host and reported", async () => {
  const { source, warnings } = importOpenApi({ openapi: "3.0.3", info: { title: "relative" }, servers: [{ url: "/api/v3" }], paths: {} });

  assert.match(source, /production: "https:\/\/api\.example\.com\/api\/v3"/);
  assert.ok(warnings.some((warning) => /server production is relative \(\/api\/v3\)/.test(warning)), warnings.join("; "));
});

test("names: identifiers from free text", () => {
  assert.equal(pascal("swagger petstore"), "SwaggerPetstore");
  assert.equal(pascal("3d models"), "_3dModels");
  assert.equal(pascal("!!!"), "Unnamed");
  assert.equal(camel("get-pet-by-id"), "getPetById");
  assert.equal(camel("2fa"), "_2fa");
  assert.equal(key("name"), "name");
  assert.equal(key("x-id"), '"x-id"');
  const taken = new Set(["a"]);
  assert.equal(unique("a", taken), "a2");
  assert.equal(unique("b", taken), "b");
});

test("names: a parameter with punctuation gets a camelCase name in code, a plain one is kept", () => {
  assert.equal(parameterName("per_page"), "perPage");
  assert.equal(parameterName("x-request-id"), "xRequestId");
  assert.equal(parameterName("page[size]"), "pageSize");
  assert.equal(parameterName("limit"), "limit");
  assert.equal(parameterName("userID"), "userID");
  assert.equal(parameterName("$"), "$");
});

test("parameters: snake_case and header wire names become camelCase names in code and stay the wire names", async () => {
  const { source } = importOpenApi(
    document({
      "/repos/{repo_id}/issues": {
        get: {
          parameters: [
            { name: "repo_id", in: "path", required: true, schema: { type: "integer" } },
            { name: "per_page", in: "query", schema: { type: "integer" } },
            { name: "perPage", in: "query", schema: { type: "integer" } },
            { name: "sort_by", in: "query", schema: { type: "string" } },
            { name: "X-Request-Id", in: "header", required: true, schema: { type: "string" } },
          ],
          responses: ok({ type: "array", items: { type: "string" } }),
        },
      },
    }),
  );
  assert.match(source, /path: \{ repoId: t\.wire\("repo_id", t\.int\(\)\) \}/);
  assert.match(source, /sortBy: t\.optional\(t\.wire\("sort_by", t\.string\(\)\)\)/);
  assert.match(source, /headers: \{ xRequestId: t\.wire\("x-request-id", t\.string\(\)\) \}/);
  // perPage is taken by a plain parameter, so per_page keeps its own name instead of clashing.
  assert.match(source, /perPage: t\.optional\(t\.int\(\)\)/);
  assert.match(source, /per_page: t\.optional\(t\.int\(\)\)/);
  const ir = await load(source);
  const params = ir.operations[0]?.params ?? [];
  assert.deepEqual(
    params.map((param) => [param.in, param.name, param.wire]),
    [["path", "repoId", "repo_id"], ["query", "per_page", undefined], ["query", "perPage", undefined], ["query", "sortBy", "sort_by"], ["header", "xRequestId", "x-request-id"]],
  );
});

test("review fixes: no code from comments, single-part allOf, self-containing lists, bare mapping names, header case, __proto__", async () => {
  assert.throws(() => importOpenApi({ openapi: "3.0.0\nimport('x')", paths: {} }), /only OpenAPI 3\.0 and 3\.1/);
  const schemas = {
    Status: { type: "string", enum: ["on", "off"] },
    Wrapped: { allOf: [{ $ref: "#/components/schemas/Status" }], description: "Wrapped." },
    Tree: { type: "array", items: { $ref: "#/components/schemas/Tree" } },
    Dog: { type: "object", properties: { kind: { type: "string" }, bark: { type: "boolean" } } },
    Pet: { oneOf: [{ $ref: "#/components/schemas/Dog" }], discriminator: { propertyName: "kind", mapping: { dog: "Dog" } } },
    Odd: { type: "object", properties: { ...(JSON.parse('{"__proto__": {"type": "string"}}') as object), status: { $ref: "#/components/schemas/Wrapped" }, tree: { $ref: "#/components/schemas/Tree" }, pet: { $ref: "#/components/schemas/Pet" } } },
  };
  const doc = document(
    { "/odd": { get: { parameters: [{ name: "X-Id", in: "header", schema: { type: "string" } }, { name: "x-id", in: "header", schema: { type: "string" } }], responses: ok({ $ref: "#/components/schemas/Odd" }) } } },
    schemas,
  );
  (doc as { components: Record<string, unknown> }).components["securitySchemes"] = { "x\nimport('node:child_process')//": { type: "http", scheme: "bearer" } };
  const { source, warnings } = importOpenApi(doc);
  const ir = await load(source);

  assert.equal(ir.operations.length, 1);
  assert.doesNotMatch(source, /^import\('node:child_process'\)/m);
  assert.match(source, /status: t\.optional\(t\.enum\(\["on", "off"\]\)\)/);
  assert.match(source, /tree: t\.optional\(t\.list\(t\.map\(t\.string\(\)\)\)\)/);
  assert.match(source, /union\("Pet", "kind", \{ dog: Dog \}\)/);
  assert.match(source, /\["__proto__"\]: t\.optional\(t\.string\(\)\)/);
  assert.match(source, /headers: \{ xId: t\.optional\(t\.wire\("x-id", t\.string\(\)\)\) \}/);
  assert.ok(warnings.some((warning) => /Tree is a list, map or other plain schema that contains itself/.test(warning)), warnings.join("; "));
});

test("oneOf without a discriminator becomes t.oneOf when the options have different JSON kinds, in a model field", async () => {
  const { source, warnings } = importOpenApi(
    document(
      {
        "/mail": {
          post: {
            operationId: "send",
            requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/Mail" } } } },
            responses: ok({ oneOf: [{ type: "string" }, { type: "array", items: { type: "string" } }] }),
          },
        },
      },
      {
        Mail: {
          type: "object",
          required: ["to"],
          properties: {
            to: { oneOf: [{ type: "string" }, { type: "array", items: { type: "string" } }] },
            cc: { anyOf: [{ type: "string" }, { type: "array", items: { type: "string" } }] },
            size: { oneOf: [{ type: "integer" }, { type: "boolean" }, { $ref: "#/components/schemas/Extra" }] },
            same: { oneOf: [{ type: "integer" }, { type: "number" }] },
            nullable: { oneOf: [{ type: "string" }, { type: "array", items: { type: "string" }, nullable: true }] },
            single: { oneOf: [{ type: "string" }] },
          },
        },
        Extra: { type: "object", properties: { a: { type: "string" } } },
      },
    ),
  );
  const ir = await load(source);

  assert.match(source, /to: t\.oneOf\(t\.string\(\), t\.list\(t\.string\(\)\)\)/);
  assert.match(source, /cc: t\.optional\(t\.oneOf\(t\.string\(\), t\.list\(t\.string\(\)\)\)\)/);
  assert.match(source, /size: t\.optional\(t\.oneOf\(t\.int\(\), t\.bool\(\), Extra\)\)/);
  assert.deepEqual(ir.types.filter((named) => named.type.kind === "oneOf").map((named) => named.name), ["IntOrBoolOrExtra", "StringOrStringList"]);
  // Same kinds, a nullable option and a single option cannot be told apart: the first option is used, with a warning.
  assert.match(source, /same: t\.optional\(t\.int\(\)\)/);
  assert.match(source, /nullable: t\.optional\(t\.string\(\)\)/);
  assert.equal(warnings.filter((warning) => /oneOf\/anyOf without a discriminator is only supported in a model field/.test(warning)).length, 3);
  // A whole result can be a oneOf too.
  assert.match(source, /returns: t\.oneOf\(t\.string\(\), t\.list\(t\.string\(\)\)\)/);
});

test("an integer with format int64 is imported as t.int() and the import says so once", () => {
  const schema = { type: "object", required: ["id"], properties: { id: { type: "integer", format: "int64" }, owner: { type: "integer", format: "int64" }, count: { type: "integer" } } };
  const { source, warnings } = importOpenApi(document({ "/ledgers": { get: { operationId: "listLedgers", responses: ok(schema) } } }));

  assert.match(source, /id: t\.int\(\)/);
  assert.deepEqual(warnings.filter((warning) => /int64/.test(warning)).length, 1);
  assert.match(warnings.join("\n"), /2 integer schemas with format int64 imported as t\.int\(\).*change ids and counters that can be that large to t\.int64\(\)/);
});

test("a document without int64 gets no int64 warning", () => {
  const { warnings } = importOpenApi(document({ "/n": { get: { operationId: "getN", responses: ok({ type: "integer" }) } } }));

  assert.deepEqual(warnings.filter((warning) => /int64/.test(warning)), []);
});

test("HEAD and OPTIONS are operations, with the typed headers of their response", async () => {
  const { source, diagnostics } = importOpenApi(
    document({
      "/files/{id}": {
        head: {
          operationId: "fileExists",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "there", headers: { ETag: { schema: { type: "string" }, required: true }, "X-RateLimit-Remaining": { schema: { type: "integer" } }, "Content-Length": { schema: { type: "integer" } }, Link: { schema: { type: "string" } }, "X-Tags": { schema: { type: "array", items: { type: "string" } } } } } },
        },
      },
      "/ping": { head: { operationId: "ping", responses: { "200": { description: "up", content: { "application/json": { schema: { type: "string" } } } } } } },
      "/files": { options: { operationId: "filesOptions", responses: { "204": { description: "allowed" } } } },
    }),
  );
  const ir = await load(source);

  assert.deepEqual(ir.operations.map((operation) => [operation.name, operation.method]), [["fileExists", "HEAD"], ["ping", "HEAD"], ["filesOptions", "OPTIONS"]]);
  assert.deepEqual(ir.operations[0]?.responseHeaders?.map((header) => [header.name, header.wire, header.optional]), [["etag", "ETag", false], ["xRatelimitRemaining", "X-RateLimit-Remaining", true]]);
  assert.deepEqual(diagnostics, []);
});

test("form bodies, custom media types, text responses and a 204 beside a JSON response", async () => {
  const schema = { type: "object", properties: { grant_type: { type: "string" } }, required: ["grant_type"] };
  const { source } = importOpenApi(
    document({
      "/token": {
        post: {
          operationId: "token",
          requestBody: { content: { "application/x-www-form-urlencoded": { schema } } },
          responses: { "200": { description: "ok", content: { "application/vnd.api+json": { schema: { type: "object", properties: { access_token: { type: "string" } } } } } }, "204": { description: "nothing" } },
        },
      },
      "/report": { get: { operationId: "report", responses: { "200": { description: "csv", content: { "text/csv": { schema: { type: "string" } } } } } } },
      "/upload": {
        post: {
          operationId: "upload",
          requestBody: { content: { "multipart/form-data": { schema: { type: "object", required: ["file"], properties: { file: { type: "string", format: "binary" }, note: { type: "string" } } }, encoding: { file: { contentType: "text/csv" } } } } },
          responses: { "204": { description: "stored" } },
        },
      },
    }),
  );
  const ir = await load(source);
  const [token, report, upload] = ir.operations;

  assert.equal(token?.form, true);
  assert.equal(token?.returnsOptional, true);
  assert.equal(token?.accept, "application/vnd.api+json");
  assert.deepEqual([report?.returns, report?.accept], [{ kind: "primitive", name: "string" }, "text/csv"]);
  assert.deepEqual(upload?.multipart, [{ name: "file", file: true, optional: false, contentType: "text/csv" }, { name: "note", file: false, optional: true }]);
});

test("a form body with nested fields cannot be form-encoded: it stays raw bytes and says so", async () => {
  const { source, diagnostics } = importOpenApi(
    document({
      "/customers": {
        post: {
          operationId: "createCustomer",
          requestBody: { content: { "application/x-www-form-urlencoded": { schema: { type: "object", properties: { name: { type: "string" }, metadata: { type: "object", additionalProperties: { type: "string" } } } } } } },
          responses: { "204": { description: "ok" } },
        },
      },
    }),
  );
  const ir = await load(source);

  assert.equal(ir.operations[0]?.form, undefined);
  assert.deepEqual(ir.operations[0]?.body, { kind: "primitive", name: "bytes" });
  assert.deepEqual(diagnostics.map((diagnostic) => diagnostic.code), ["body-raw-bytes"]);
});

test("per-operation security: security: [] makes an operation public, alternatives become an auth comment", async () => {
  const ok = { "200": { description: "ok" } };
  const doc = document(
    {
      "/health": { get: { operationId: "health", security: [], responses: ok } },
      "/orders": { get: { operationId: "listOrders", responses: ok } },
      "/either": { get: { operationId: "either", security: [{ key: [] }, { oauth: ["read"] }], responses: ok } },
      "/maybe": { get: { operationId: "maybe", security: [{}, { key: [] }], responses: ok } },
      "/same": { get: { operationId: "same", security: [{ key: [] }], responses: ok } },
      "/odd": { get: { operationId: "odd", security: [{ mystery: [] }], responses: ok } },
    },
    {},
    { security: [{ key: [] }] },
  );
  (doc as { components: Record<string, unknown> }).components["securitySchemes"] = {
    key: { type: "apiKey", in: "header", name: "X-API-Key" },
    oauth: { type: "oauth2", flows: { clientCredentials: { tokenUrl: "https://auth.test/token", scopes: {} } } },
    mystery: { type: "mutualTLS" },
  };
  const { source, warnings } = importOpenApi(doc);
  const ir = await load(source);
  const byName = new Map(ir.operations.map((operation) => [operation.name, operation]));

  assert.match(source, /health: get\("\/health", \{ auth: \[\] \}\),/);
  assert.deepEqual(byName.get("health")?.auth, []);
  assert.equal(byName.get("listOrders")?.auth, undefined);
  assert.match(source, /\/\/ either: any one of these authenticates; once the recipes are in use, add auth: \[\[apiKeyHeader\], \[oauthClientCredentials\]\]\.\n\s+either: get/);
  assert.match(source, /\/\/ maybe: authentication is optional; once the recipes are in use, add auth: \[\[\], \[apiKeyHeader\]\]\./);
  assert.doesNotMatch(source, /\/\/ same:/);
  assert.match(source, /\/\/ odd: this authenticates; once the recipes are in use, add auth: \[\[mystery\]\]\./);
  assert.ok(warnings.some((warning) => /odd: security scheme mystery has no recipe/.test(warning)));
});
