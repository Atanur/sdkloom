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
