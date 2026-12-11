// Recipe recommendations: what a document suggests, with evidence, in a fixed order; never a change to the document or project.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { recommendRecipes, renderRecommendations } from "@sdkloom/openapi";

const RECIPES_DIR = join(import.meta.dirname, "..", "..", "cli", "recipes");

const DOCUMENT = {
  openapi: "3.0.3",
  info: { title: "shop", version: "1" },
  components: {
    securitySchemes: {
      token: { type: "http", scheme: "bearer" },
      key: { type: "apiKey", in: "header", name: "X-Api-Key" },
      cookie: { type: "apiKey", in: "cookie", name: "session" },
      machine: { type: "oauth2", flows: { clientCredentials: { tokenUrl: "https://auth.test/token", scopes: {} } } },
    },
    parameters: { Version: { name: "Api-Version", in: "header", schema: { type: "string" } } },
    responses: { Limited: { description: "slow down", headers: { "Retry-After": { schema: { type: "integer" } }, "X-RateLimit-Reset": { schema: { type: "integer" } } } } },
  },
  paths: {
    "/orders": {
      parameters: [{ $ref: "#/components/parameters/Version" }],
      post: {
        parameters: [{ name: "Idempotency-Key", in: "header", schema: { type: "string" } }],
        responses: { "201": { description: "ok", headers: { "X-Request-Id": { schema: { type: "string" } } } }, "429": { $ref: "#/components/responses/Limited" } },
      },
      get: { responses: { "200": { description: "ok" }, "503": { description: "down" } } },
    },
  },
};

test("security schemes, headers and statuses each recommend their recipe, in a fixed order with evidence", () => {
  const found = recommendRecipes(DOCUMENT);

  assert.deepEqual(found.map((entry) => entry.recipe), ["bearer", "apiKeyHeader", "oauthClientCredentials", "retry", "rateLimit", "idempotencyKey", "apiVersionHeader", "requestId"]);
  assert.deepEqual(found.find((entry) => entry.recipe === "bearer")?.evidence, ["securitySchemes.token"]);
  const retry = found.find((entry) => entry.recipe === "retry");
  assert.deepEqual(retry?.evidence, ["GET /orders responses.503", "POST /orders responses.429", "POST /orders responses.429 header Retry-After"]);
  assert.equal(retry?.count, 3);
  assert.deepEqual(found.find((entry) => entry.recipe === "apiVersionHeader")?.evidence, ["GET /orders header Api-Version", "POST /orders header Api-Version"]);
});

test("every recommended recipe exists in packages/cli/recipes", () => {
  const available = readdirSync(RECIPES_DIR).map((file) => file.replace(/\.ts$/, ""));
  for (const entry of recommendRecipes(DOCUMENT)) assert.ok(available.includes(entry.recipe), entry.recipe);
});

test("the same document gives the same list, and a malformed one gives none", () => {
  assert.deepEqual(recommendRecipes(DOCUMENT), recommendRecipes(structuredClone(DOCUMENT)));
  assert.deepEqual(recommendRecipes(null), []);
  assert.deepEqual(recommendRecipes({ paths: { "/x": { get: { parameters: [{ $ref: "#/nope" }], responses: "bad" } } } }), []);
});

test("recommending never changes the document", () => {
  const copy = structuredClone(DOCUMENT);
  recommendRecipes(copy);
  assert.deepEqual(copy, DOCUMENT);
});

test("the text form says nothing was added and how to add a recipe, and cuts long evidence", () => {
  const many = { paths: Object.fromEntries(["/a", "/b", "/c", "/d", "/e"].map((path) => [path, { get: { responses: { "429": { description: "x" } } } }])) };
  const lines = renderRecommendations(recommendRecipes(many));

  assert.match(lines[0] ?? "", /nothing was added; run sdkloom recipe add <name>/);
  assert.equal(lines[1], "  retry: operations answer 429 or 503, or send Retry-After: retry them with backoff (GET /a responses.429, GET /b responses.429, GET /c responses.429, and 2 more)");
  assert.deepEqual(renderRecommendations([]), []);
});
