// Diagnostics: everything the importer omits or approximates is reported with a code, a place, a fix and the source fragment.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { acknowledge, blocking, checklist, importOpenApi } from "@sdkloom/openapi";

const SHOP = JSON.parse(readFileSync(join(import.meta.dirname, "..", "..", "..", "examples", "openapi-shop", "openapi.json"), "utf8")) as unknown;

test("each warning has a stable code, a location, a suggestion and whether it is lossy", () => {
  const { diagnostics, warnings } = importOpenApi(SHOP);

  assert.deepEqual(
    diagnostics.map((diagnostic) => [diagnostic.code, diagnostic.lossy]),
    [
      ["cookie-parameter", true],
      ["recursive-schema", true],
      ["method-unsupported", true],
    ],
  );
  assert.equal(warnings.length, diagnostics.length);
  for (const diagnostic of diagnostics) {
    assert.equal(diagnostic.severity, "warning");
    assert.equal(diagnostic.acknowledged, false);
    assert.ok(diagnostic.location !== "" && diagnostic.suggestion !== "" && diagnostic.message !== "");
  }
  const head = diagnostics.find((diagnostic) => diagnostic.code === "method-unsupported");
  assert.equal(head?.location, "TRACE /health");
  assert.equal(diagnostics.find((diagnostic) => diagnostic.code === "cookie-parameter")?.location, "listProducts");
});

test("a diagnostic keeps the fragment of the document it is about", () => {
  const { diagnostics } = importOpenApi(SHOP);

  const cookie = diagnostics.find((diagnostic) => diagnostic.code === "cookie-parameter");
  assert.equal((cookie?.fragment as { name: string } | undefined)?.name, "session");
  assert.equal((cookie?.fragment as { in: string } | undefined)?.in, "cookie");
  assert.deepEqual(diagnostics.find((diagnostic) => diagnostic.code === "recursive-schema")?.fragment, { $ref: "#/components/schemas/Category" });
  assert.ok(JSON.stringify(diagnostics.find((diagnostic) => diagnostic.code === "method-unsupported")?.fragment).includes("health"));
  // Diagnostics are plain data: they survive a round trip through JSON.
  assert.deepEqual(JSON.parse(JSON.stringify(diagnostics)), diagnostics);
});

test("lossy schema constructs get their own codes", () => {
  const response = (schema: unknown): unknown => ({ "200": { description: "ok", content: { "application/json": { schema } } } });
  const document = {
    openapi: "3.1.0",
    info: { title: "lossy" },
    servers: [{ url: "https://api.test" }],
    paths: {
      "/a": { get: { operationId: "a", responses: response({ type: "object" }) } },
      "/b": {
        get: {
          operationId: "b",
          responses: response({
            type: "object",
            properties: {
              n: { enum: [1, 2] },
              k: { type: "weird" },
              f: { type: "string", format: "binary" },
              u: { oneOf: [{ type: "string" }, { type: "string", format: "date" }] },
              x: { $ref: "https://other.test/x.json" },
              y: { $ref: "#/components/schemas/Gone" },
            },
          }),
        },
      },
      "/c": { post: { operationId: "c", requestBody: { content: { "text/csv": { schema: { type: "string" } } } }, responses: { "204": { description: "none" } } } },
    },
  };

  const { diagnostics } = importOpenApi(document);

  assert.deepEqual(
    diagnostics.map((diagnostic) => diagnostic.code).sort(),
    ["body-raw-bytes", "binary-in-model", "enum-non-string", "free-form-object", "free-form-object", "ref-external", "ref-missing", "union-approximated", "unsupported-type"].sort(),
  );
  assert.ok(diagnostics.every((diagnostic) => diagnostic.lossy));
});

test("things the importer repairs are not lossy", () => {
  const { diagnostics } = importOpenApi({ openapi: "3.0.3", info: { title: "plain" }, paths: { "/things/{id}": { get: { operationId: "get", responses: { "200": { description: "ok" } } } } } });

  assert.deepEqual(
    diagnostics.map((diagnostic) => [diagnostic.code, diagnostic.lossy]),
    [
      ["no-servers", false],
      ["path-parameter-undeclared", false],
    ],
  );
  assert.deepEqual(blocking(diagnostics), []);
});

test("blocking is what --strict fails on: lossy and not acknowledged", () => {
  const { diagnostics } = importOpenApi(SHOP);

  assert.deepEqual(blocking(diagnostics).map((diagnostic) => diagnostic.code), ["cookie-parameter", "recursive-schema", "method-unsupported"]);
  const accepted = acknowledge(diagnostics, ["recursive-schema", "cookie-parameter:listProducts"]);
  assert.deepEqual(blocking(accepted).map((diagnostic) => diagnostic.code), ["method-unsupported"]);
  assert.equal(acknowledge(diagnostics, []), diagnostics);
});

test("the review checklist lists open items first, with the fix and the source fragment", () => {
  const { diagnostics } = importOpenApi(SHOP);
  const text = checklist("openapi.json", acknowledge(diagnostics, ["cookie-parameter"]));

  assert.match(text, /^# Review checklist: openapi\.json\n\n3 items to review/);
  assert.match(text, /- \[ \] \*\*method-unsupported\*\* \(lossy\) `TRACE \/health`/);
  assert.match(text, /- \[x\] \*\*cookie-parameter\*\* \(acknowledged\) `listProducts`/);
  assert.match(text, / {2}- Fix: send the cookie from a middleware/);
  assert.match(text, /```json\n {4}\{\n {6}"name": "session"/);
  assert.ok(text.indexOf("method-unsupported") < text.indexOf("cookie-parameter"), "open items come before acknowledged ones");
  assert.match(checklist("x.json", []), /Nothing to review/);
});

test("a long fragment is cut in the checklist but kept whole in the diagnostic", () => {
  const properties = Object.fromEntries(Array.from({ length: 40 }, (_, index) => [`field${index}`, { type: "weird" }]));
  const { diagnostics } = importOpenApi({
    openapi: "3.0.3",
    info: { title: "big" },
    servers: [{ url: "https://api.test" }],
    paths: { "/a": { get: { operationId: "a", responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { many: { type: "weird", properties } } } } } } } } } },
  });

  const unsupported = diagnostics.find((diagnostic) => diagnostic.code === "unsupported-type");
  assert.equal(Object.keys((unsupported?.fragment as { properties: object }).properties).length, 40);
  assert.match(checklist("big.json", diagnostics), /\n {4}…\n/);
});

const ok200 = (schema: unknown): unknown => ({ "200": { description: "ok", content: { "application/json": { schema } } } });

test("approximations beyond schemas are diagnosed too: several types, ignored responses, webhooks, callbacks and keywords", () => {
  const { diagnostics } = importOpenApi({
    openapi: "3.1.0",
    info: { title: "more" },
    servers: [{ url: "https://api.test" }],
    webhooks: { newPet: { post: { responses: { "200": { description: "ok" } } } } },
    paths: {
      "/a": {
        get: {
          operationId: "a",
          callbacks: { done: { "{$request.query.url}": { post: { responses: { "200": { description: "ok" } } } } } },
          responses: {
            ...(ok200({ type: "object", properties: { n: { type: ["string", "integer"] }, k: { type: "string", const: "fixed" } } }) as object),
            "201": { description: "created" },
            default: { description: "error" },
          },
        },
      },
    },
  });

  assert.deepEqual(
    diagnostics.map((diagnostic) => `${diagnostic.code} ${diagnostic.location}`).sort(),
    ["callbacks-ignored a", "error-range-generic a", "multiple-types AResponseN", "schema-keyword-ignored AResponseK", "webhooks-ignored webhooks"].sort(),
  );
  assert.deepEqual(diagnostics.filter((diagnostic) => !diagnostic.lossy).map((diagnostic) => diagnostic.code), ["error-range-generic"]);
  // The 201 without content makes the result optional instead of being ignored.
  assert.equal(diagnostics.some((diagnostic) => diagnostic.code === "response-ignored"), false);
  assert.deepEqual(diagnostics.find((diagnostic) => diagnostic.code === "error-range-generic")?.fragment, { default: { description: "error" } });
  assert.deepEqual(diagnostics.find((diagnostic) => diagnostic.code === "schema-keyword-ignored")?.fragment, { const: "fixed" });
  assert.deepEqual(diagnostics.find((diagnostic) => diagnostic.code === "multiple-types")?.fragment, { type: ["string", "integer"] });
});

test("a schema used in several places reports each problem once", () => {
  const free = { type: "object", additionalProperties: true };
  const { diagnostics } = importOpenApi({
    openapi: "3.0.3",
    info: { title: "dup" },
    servers: [{ url: "https://api.test" }],
    paths: { "/a": { get: { operationId: "a", parameters: [{ name: "q", in: "query", schema: { $ref: "#/components/schemas/Free" } }], responses: ok200({ $ref: "#/components/schemas/Free" }) } } },
    components: { schemas: { Free: free } },
  });

  assert.equal(diagnostics.filter((diagnostic) => diagnostic.code === "free-form-object" && diagnostic.location === "Free").length, 1);
});
