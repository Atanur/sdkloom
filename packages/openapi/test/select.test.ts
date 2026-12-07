// Subset selection: a focused SDK keeps some operations and only the models they use, directly or through other models.

import { test } from "node:test";
import assert from "node:assert/strict";
import { importOpenApi, OpenApiError } from "@sdkloom/openapi";
import { load, zoo } from "./support.ts";

const names = async (source: string): Promise<string[]> => (await load(source)).operations.map((operation) => operation.name).sort();
const models = (source: string): string[] => [...source.matchAll(/^const (\w+) = model\(/gm)].map((match) => match[1] ?? "").sort();

test("tags keep their operations and only the models those use", async () => {
  const { source, summary } = importOpenApi(zoo(), { select: { tags: ["animals"] } });

  assert.deepEqual(await names(source), ["createAnimal", "getAnimal", "listAnimals"]);
  assert.deepEqual(models(source), ["Animal", "Habitat"]);
  assert.deepEqual(summary, { operations: { total: 5, selected: 3 }, models: { total: 5, declared: 2 }, overlayApplied: 0 });
});

test("operations are selected by operationId or by method and path, and models are pruned transitively", async () => {
  const { source } = importOpenApi(zoo(), { select: { operations: ["GET /keepers", "checkHealth"] } });

  assert.deepEqual(await names(source), ["checkHealth", "listKeepers"]);
  // Keeper uses Animal, which uses Habitat (and checkHealth has an inline model); Ticket and Unused are not reachable.
  assert.deepEqual(models(source), ["Animal", "CheckHealthResponse", "Habitat", "Keeper"]);
});

test("models select the operations that use them, through other models too", async () => {
  const { source } = importOpenApi(zoo(), { select: { models: ["Habitat"] } });

  assert.deepEqual(await names(source), ["createAnimal", "getAnimal", "listAnimals", "listKeepers"]);
  assert.deepEqual(models(source), ["Animal", "Habitat", "Keeper"]);
});

test("the criteria add up: an operation is kept when it matches any of them", async () => {
  const { source } = importOpenApi(zoo(), { select: { tags: ["ops"], operations: ["getAnimal"] } });

  assert.deepEqual(await names(source), ["checkHealth", "getAnimal"]);
});

test("without a selection every operation is kept, and models no operation uses are left out", async () => {
  const { source, summary } = importOpenApi(zoo());

  assert.equal((await names(source)).length, 5);
  assert.deepEqual(models(source), ["Animal", "CheckHealthResponse", "Habitat", "Keeper"]);
  assert.deepEqual(summary.operations, { total: 5, selected: 5 });
});

test("a selection kept in the overlay and one from the command line are combined; exclusions win over both", async () => {
  const { source } = importOpenApi(zoo(), {
    overlay: { select: { tags: ["staff"] }, operations: { createAnimal: { exclude: true } } },
    select: { tags: ["animals"] },
  });

  assert.deepEqual(await names(source), ["getAnimal", "listAnimals", "listKeepers"]);
});

test("a selection that matches nothing is an error that names what did not match", () => {
  const fails = (options: Parameters<typeof importOpenApi>[1], message: RegExp): void =>
    assert.throws(() => importOpenApi(zoo(), options), (error: unknown) => error instanceof OpenApiError && message.test(error.message));
  fails({ select: { tags: ["animals", "zebras"] } }, /the selection matches no operation for: tag zebras$/);
  fails({ select: { operations: ["getCamel", "GET /nothing"] } }, /operation getCamel, operation GET \/nothing/);
  fails({ select: { models: ["Camel"] } }, /--models Camel: the document has no component schema of that name/);
  fails({ select: { models: ["Unused"] } }, /matches no operation for: model Unused/);
  fails({ select: { tags: ["ops"] }, overlay: { operations: { checkHealth: { exclude: true } } } }, /no operation is left after the selection/);
});
