// sdkloom contract --allow-write: write operations run only when named, against a sandbox, and are checked like reads.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fieldDrift } from "../src/commands/contract.ts";
import { run } from "../src/run.ts";
import type { Ir } from "@sdkloom/ir";

const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const root = mkdtempSync(join(REPO, ".tmp", "contract-write-"));
after(() => rmSync(root, { recursive: true, force: true }));

const DEFINITION = [
  'import { del, get, middleware, model, post, put, sdk, t } from "@sdkloom/core";',
  'const Pet = model("Pet", { id: t.string(), name: t.string() });',
  'const NewPet = model("NewPet", { name: t.string(), ownerId: t.optional(t.string({ wire: "owner_id" })) });',
  'const bearer = middleware("bearer", { config: { apiKey: t.secret() } }, async (req, next, ctx) => next(req.withHeader("authorization", `Bearer ${ctx.config.apiKey}`)));',
  'export default sdk("Petstore", {',
  '  servers: { production: "https://petstore.example.com/v1" },',
  "  use: [bearer],",
  "  operations: {",
  '    getPet: get("/pets/{id}", { path: { id: t.string() }, returns: Pet }),',
  '    createPet: post("/pets", { body: NewPet, returns: Pet }),',
  '    renamePet: put("/pets/{id}", { path: { id: t.string() }, body: NewPet, returns: Pet }),',
  '    deletePet: del("/pets/{id}", { path: { id: t.string() } }),',
  "  },",
  "});",
  "",
].join("\n");

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly body: string;
}

const GOOD_PET = { status: 200, body: { id: "p1", name: "Rex" } };

let sandbox: Server;
let base = "";
let seen: Seen[] = [];
/** What the sandbox answers to a POST or PUT; tests change it to provoke drift. */
let writeAnswer: { status: number; body: unknown } = GOOD_PET;

async function sdkloom(...argv: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, { cwd: root, out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out, err };
}

const contract = (...extra: string[]): ReturnType<typeof sdkloom> => sdkloom("contract", "--base-url", base, "--config", '{"apiKey":"k"}', ...extra);
const writesSeen = (): Seen[] => seen.filter((request) => request.method !== "GET");

assert.equal((await sdkloom("init")).code, 0);
writeFileSync(join(root, "sdk", "index.ts"), DEFINITION);
sandbox = createServer((request, response) => {
  const chunks: Uint8Array[] = [];
  request.on("data", (chunk: Uint8Array) => chunks.push(chunk));
  request.on("end", () => {
    seen.push({ method: request.method ?? "", url: request.url ?? "", body: chunks.map((chunk) => new TextDecoder().decode(chunk, { stream: true })).join("") });
    if (request.method === "DELETE") {
      response.writeHead(204).end();
      return;
    }
    const answer = request.method === "GET" ? GOOD_PET : writeAnswer;
    response.writeHead(answer.status, { "content-type": "application/json" });
    response.end(JSON.stringify(answer.body));
  });
});
await new Promise<void>((resolve) => sandbox.listen(0, "127.0.0.1", () => resolve()));
const address = sandbox.address();
base = `http://127.0.0.1:${typeof address === "object" && address !== null ? address.port : 0}/v1`;

after(async () => {
  sandbox.closeAllConnections();
  await new Promise<void>((resolve) => sandbox.close(() => resolve()));
});

const ARGS = JSON.stringify({
  getPet: { id: "p1" },
  createPet: { body: { name: "Rex", ownerId: "o1" } },
  renamePet: { id: "p1", body: { name: "Max" } },
  deletePet: { id: "p1" },
});

test("by default only reads are called, even when --args holds arguments for write operations", async () => {
  seen = [];
  writeAnswer = GOOD_PET;
  const result = await contract("--args", ARGS);

  assert.equal(result.code, 0, result.err.join("\n"));
  assert.deepEqual(seen.map((request) => `${request.method} ${request.url}`), ["GET /v1/pets/p1"]);
  assert.deepEqual(result.out, ["✓ getPet", "contract: 1 match, 0 differ, 0 failed, 0 skipped", "contract: checked 1 of 1 read operations"]);
});

test("named write operations run in the order named, with their arguments, and are reported as writes", async () => {
  seen = [];
  writeAnswer = GOOD_PET;
  const result = await contract("--args", ARGS, "--allow-write", "createPet, renamePet,deletePet");

  assert.equal(result.code, 0, result.err.join("\n"));
  assert.deepEqual(
    seen.map((request) => `${request.method} ${request.url}`),
    ["GET /v1/pets/p1", "POST /v1/pets", "PUT /v1/pets/p1", "DELETE /v1/pets/p1"],
  );
  // The body is serialized with the wire name of the field, not its SDK name.
  assert.deepEqual(JSON.parse(writesSeen()[0]?.body ?? ""), { name: "Rex", owner_id: "o1" });
  assert.deepEqual(JSON.parse(writesSeen()[1]?.body ?? ""), { name: "Max" });
  assert.match(result.out[0] ?? "", /^contract: writing for real: POST createPet, PUT renamePet, DELETE deletePet \(opted in with --allow-write\)/);
  assert.equal(result.out[1], "✓ getPet");
  assert.deepEqual(result.out.slice(2, 5), ["✓ createPet (write)", "✓ renamePet (write)", "✓ deletePet (write)"]);
  assert.deepEqual(result.out.slice(5), ["contract: 4 match, 0 differ, 0 failed, 0 skipped", "contract: checked 1 of 1 read operations", "contract: checked 3 of 3 write operations"]);
});

test("a write answer that does not decode differs, and unknown answer fields are listed", async () => {
  writeAnswer = { status: 200, body: { id: 7, name: "Rex" } };
  const bad = await contract("--args", ARGS, "--allow-write", "createPet");
  assert.equal(bad.code, 1);
  assert.ok(bad.out.includes("✗ createPet (write): the answer does not match the definition: $.id: expected a string, got number 7"), bad.out.join("\n"));

  writeAnswer = { status: 200, body: { id: "p1", name: "Rex", color: "brown" } };
  const extra = await contract("--args", ARGS, "--allow-write", "createPet");
  assert.equal(extra.code, 0);
  assert.ok(extra.out.includes("✓ createPet (write): the API also sends $.color (not in the definition)"), extra.out.join("\n"));
});

test("a request body with fields the definition lacks, or without ones it requires, differs", async () => {
  writeAnswer = GOOD_PET;
  const args = JSON.stringify({ createPet: { body: { name: "Rex", nickname: "R" } }, renamePet: { id: "p1", body: { ownerId: "o1" } } });
  const result = await contract("--args", args, "--allow-write", "createPet,renamePet");

  assert.equal(result.code, 1);
  assert.ok(result.out.includes("✗ createPet (write): the request does not match the definition: sent $.nickname (not in the definition)"), result.out.join("\n"));
  assert.ok(result.out.includes("✗ renamePet (write): the request does not match the definition: left out $.name (required by the definition)"), result.out.join("\n"));

  // Request drift and answer drift are both reported when both happen.
  writeAnswer = { status: 200, body: { id: 1, name: "Rex" } };
  const both = await contract("--args", JSON.stringify({ createPet: { body: { name: "Rex", nickname: "R" } } }), "--allow-write", "createPet");
  assert.ok(both.out.some((line) => line.startsWith("✗ createPet (write): the request does not match the definition: sent $.nickname") && line.includes("; the answer does not match the definition: $.id")), both.out.join("\n"));
});

test("an error answer to a write is reported as failed and the run exits 1", async () => {
  writeAnswer = { status: 500, body: { error: "boom" } };
  const result = await contract("--args", ARGS, "--allow-write", "createPet");

  assert.equal(result.code, 1);
  assert.match(result.out.find((line) => line.startsWith("✗ createPet (write): ")) ?? "", /ApiError/);
  assert.ok(result.out.includes("contract: 1 match, 0 differ, 1 failed, 0 skipped"), result.out.join("\n"));
});

test("invalid --allow-write is refused as a whole before anything is sent", async () => {
  const cases: readonly { readonly flag: string; readonly args: string; readonly message: RegExp }[] = [
    { flag: "nope", args: ARGS, message: /--allow-write nope: no such operation/ },
    { flag: "getPet", args: ARGS, message: /--allow-write getPet: GET operations only read and are always checked/ },
    { flag: "createPet,createPet", args: ARGS, message: /--allow-write createPet: named twice/ },
    { flag: "createPet,", args: ARGS, message: /--allow-write takes operation names separated by commas/ },
    { flag: "createPet", args: "{}", message: /--allow-write createPet: needs --args for body/ },
    { flag: "renamePet", args: '{"renamePet":{"body":{"name":"Max"}}}', message: /--allow-write renamePet: needs --args for id/ },
    { flag: "deletePet,renamePet", args: '{"renamePet":"not an object"}', message: /--allow-write deletePet: needs --args for id\n--allow-write renamePet: needs --args for id, body/ },
  ];
  for (const { flag, args, message } of cases) {
    seen = [];
    const result = await contract("--args", args, "--allow-write", flag);
    assert.equal(result.code, 1, flag);
    assert.match(result.err.join("\n"), message, flag);
    assert.match(result.err.join("\n"), /nothing was sent/, flag);
    assert.deepEqual(seen, [], `${flag}: no request may be sent`);
  }
});

test("fieldDrift reports undeclared and missing required fields through nested types, each path once", () => {
  const ir = {
    types: [{ name: "Owner", type: { kind: "object", fields: [{ name: "id", type: { kind: "primitive", name: "string" }, optional: false, nullable: false }] } }],
  } as unknown as Ir;
  const type = { kind: "list", item: { kind: "ref", name: "Owner" } } as const;

  assert.deepEqual(fieldDrift(ir, type, [{ id: "1", x: 1 }, { x: 2 }, {}]), { unknown: ["$[].x"], missing: ["$[].id"] });
});
