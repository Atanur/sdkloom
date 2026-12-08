import { test } from "node:test";
import assert from "node:assert/strict";
import { NotFoundError } from "../generated/typescript/src/index.ts";
import { examples, mockClient } from "../generated/typescript/src/testing.ts";

test("getPet returns the pet and sends the API key", async () => {
  const { client, mock } = mockClient({ apiKey: "secret" });
  mock.getPet.returns(examples.Pet({ id: "p1", name: "Rex" }));

  const pet = await client.getPet({ id: "p1" });

  assert.equal(pet.name, "Rex");
  assert.equal(mock.getPet.calls[0]?.header("authorization"), "Bearer secret");
});

test("getPet turns a 404 into NotFoundError", async () => {
  const { client, mock } = mockClient();
  mock.getPet.fails(404, { message: "no such pet" });

  await assert.rejects(client.getPet({ id: "missing" }), NotFoundError);
});

test("getPet retries a 503 after backing off, and reports the call", async () => {
  const { client, mock } = mockClient({ retryJitter: false });
  mock.getPet.fails(503).then.returns(examples.Pet({ id: "p2", name: "Max" }));

  const pet = await client.getPet({ id: "p2" });

  assert.equal(pet.name, "Max");
  assert.equal(mock.getPet.calls.length, 2);
  assert.equal(mock.clock.now(), 100);
  assert.deepEqual(mock.events.map((event) => event.name), ["request.start", "retry", "request.retry", "http.request", "request.end"]);
  assert.deepEqual(mock.events.at(-1)?.fields, { operation: "getPet", method: "GET", path: "/pets/{id}", url: "http://mock.sdkloom.invalid/pets/p2", attempt: 2, status: 200, durationMs: 100 });
});
