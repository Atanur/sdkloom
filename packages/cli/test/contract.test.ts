// sdkloom contract: read operations of a real API are checked against the definition.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Ir } from "@sdkloom/ir";
import { unknownFields } from "../src/commands/contract.ts";
import { run } from "../src/run.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const root = mkdtempSync(join(REPO, ".tmp", "contract-"));
after(() => rmSync(root, { recursive: true, force: true }));

async function sdkloom(...argv: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, { cwd: root, out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out, err };
}

test("read operations are called on the real API: answers that do not decode fail, unknown fields are listed", async () => {
  assert.equal((await sdkloom("init")).code, 0);
  const seen: string[] = [];
  let validList = false;
  const api = createServer((request, response) => {
    seen.push(`${request.method ?? ""} ${request.url ?? ""} ${String(request.headers["authorization"])}`);
    response.writeHead(200, { "content-type": "application/json" });
    // listPets answers with a number id: the definition says string.
    response.end(request.url === "/v1/pets/p1" ? JSON.stringify({ id: "p1", name: "Rex", color: "brown" }) : JSON.stringify([{ id: validList ? "1" : 1, name: "Rex" }]));
  });
  await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", () => resolve()));
  const address = api.address();
  const base = `http://127.0.0.1:${typeof address === "object" && address !== null ? address.port : 0}/v1`;
  try {
    const withoutArgs = await sdkloom("contract", "--base-url", base, "--config", '{"apiKey":"k"}');
    assert.equal(withoutArgs.code, 1);
    assert.deepEqual(withoutArgs.out.slice(0, 2), ["- getPet: needs --args for id", "✗ listPets: the answer does not match the definition: $[0].id: expected a string, got number 1"]);
    assert.equal(withoutArgs.out.at(-2), "contract: 0 match, 1 differ, 0 failed, 1 skipped");
    assert.equal(withoutArgs.out.at(-1), "contract: checked 1 of 2 read operations");

    const withArgs = await sdkloom("contract", "--base-url", base, "--config", '{"apiKey":"k"}', "--args", '{"getPet":{"id":"p1"}}');
    assert.equal(withArgs.out[0], "✓ getPet: the API also sends $.color (not in the definition)");
    assert.equal(withArgs.out.at(-2), "contract: 1 match, 1 differ, 0 failed, 0 skipped");
    assert.equal(withArgs.out.at(-1), "contract: checked 2 of 2 read operations");
    assert.ok(seen.includes("GET /v1/pets/p1 Bearer k"), seen.join("\n"));

    // One operation checked and one skipped: a pass by default, a failure with --strict.
    validList = true;
    const partial = await sdkloom("contract", "--base-url", base, "--config", '{"apiKey":"k"}');
    assert.equal(partial.code, 0);
    assert.equal(partial.out.at(-1), "contract: checked 1 of 2 read operations");
    const strict = await sdkloom("contract", "--base-url", base, "--config", '{"apiKey":"k"}', "--strict");
    assert.equal(strict.code, 1);
    assert.deepEqual(strict.err, ["--strict: 1 read operation was not checked: getPet; pass --args for them"]);
    const complete = await sdkloom("contract", "--base-url", base, "--config", '{"apiKey":"k"}', "--args", '{"getPet":{"id":"p1"}}', "--strict");
    assert.equal(complete.code, 0);
  } finally {
    api.closeAllConnections();
    await new Promise<void>((resolve) => api.close(() => resolve()));
  }
  assert.match((await sdkloom("contract")).err[0] ?? "", /name the API to check: sdkloom contract --base-url/);
  assert.match((await sdkloom("contract", "--base-url", base, "--args", "[]")).err[0] ?? "", /--args must be a JSON object/);
});

test("unknown fields are found through refs, lists, maps and union variants, each path once", () => {
  const ir = {
    types: [
      { name: "Card", type: { kind: "object", fields: [{ name: "last4", type: { kind: "primitive", name: "string" }, optional: false, nullable: false }] } },
      { name: "Method", type: { kind: "union", discriminator: "type", variants: [{ tag: "card", type: "Card" }] } },
    ],
  } as unknown as Ir;
  const type = { kind: "map", value: { kind: "list", item: { kind: "ref", name: "Method" } } } as const;
  const value = { a: [{ type: "card", last4: "4242", brand: "visa" }, { type: "card", last4: "1", brand: "x" }, { type: "wallet", id: 1 }], b: "not a list" };

  assert.deepEqual(unknownFields(ir, type, value), ["${}[].brand"]);
});
