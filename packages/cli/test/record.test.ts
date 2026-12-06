// sdkloom record: a real call becomes a scenario with secrets masked, and the scenario replays in every language.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/run.ts";
import { passedIn } from "./matrix.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const root = mkdtempSync(join(REPO, ".tmp", "record-"));
after(() => rmSync(root, { recursive: true, force: true }));

async function sdkloom(...argv: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, { cwd: root, out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out, err };
}

test("a recorded call replays in TypeScript, Python and Java without the real secret", async () => {
  assert.equal((await sdkloom("init")).code, 0);
  const configPath = join(root, "sdkloom.config.ts");
  writeFileSync(configPath, readFileSync(configPath, "utf8").replace('typescript: { package: "petstore-sdk" } }', 'typescript: { package: "petstore-sdk" }, python: { package: "petstore-sdk" }, java: { package: "com.example.petstore" } }'));
  const seen: string[] = [];
  const api = createServer((request, response) => {
    seen.push(`${request.method ?? ""} ${request.url ?? ""} ${String(request.headers["authorization"])}`);
    request.on("data", () => undefined);
    request.on("end", () => {
      response.writeHead(200, { "content-type": "application/json", "x-request-id": "req_1", "set-cookie": "session=secret" });
      response.end(JSON.stringify({ id: "p 1", name: "Rex", tag: "real-key-in-body", extra: 1 }));
    });
  });
  await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", () => resolve()));
  const address = api.address();
  const base = `http://127.0.0.1:${typeof address === "object" && address !== null ? address.port : 0}/v1`;
  try {
    const recorded = await sdkloom("record", "getPet", "--args", '{"id":"p 1"}', "--config", '{"apiKey":"real-key"}', "--base-url", base);

    assert.equal(recorded.code, 0, recorded.err.join("\n"));
    assert.deepEqual(seen, ["GET /v1/pets/p%201 Bearer real-key"]);
    assert.ok(recorded.out.includes('recorded getPet (HTTP 200) in scenarios/0002-get-pet-recorded.json; 1 secret value replaced by "recorded-secret"'), recorded.out.join("\n"));
    const text = readFileSync(join(root, "scenarios", "0002-get-pet-recorded.json"), "utf8");
    assert.doesNotMatch(text, /real-key/);
    assert.doesNotMatch(text, /session=secret/);
    const scenario = JSON.parse(text) as { config: object; expectRequest: { path: string; headers: Record<string, string> }; respond: { headers: object; json: { tag: string } }; expect: object };
    assert.deepEqual(scenario.config, { apiKey: "recorded-secret" });
    assert.equal(scenario.expectRequest.path, "/pets/p%201");
    assert.equal(scenario.expectRequest.headers["authorization"], "Bearer recorded-secret");
    assert.deepEqual(scenario.respond.headers, { "x-request-id": "req_1" });
    assert.equal(scenario.respond.json.tag, "recorded-secret-in-body");
    assert.deepEqual(scenario.expect, { equals: { id: "p 1", name: "Rex", tag: "recorded-secret-in-body", extra: 1 } });
  } finally {
    api.closeAllConnections();
    await new Promise<void>((resolve) => api.close(() => resolve()));
  }

  const replay = await sdkloom("test");
  assert.ok(["typescript", "python", "java"].every((language) => passedIn(replay.out, "0002-get-pet-recorded", language)), replay.out.join("\n"));
});

test("record explains what it needs", async () => {
  const missing = await sdkloom("record", "nope");

  assert.equal(missing.code, 1);
  assert.match(missing.err.join("\n"), /name an operation to record: getPet, listPets, createPet/);
});

test("secrets are masked in every form they take", async () => {
  const configPath = join(root, "sdkloom.config.ts");
  writeFileSync(configPath, readFileSync(configPath, "utf8").replace(/  targets: .*\n/, '  targets: { typescript: { package: "petstore-sdk" } },\n'));
  const api = createServer((request, response) => {
    request.on("data", () => undefined);
    request.on("end", () => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ id: "1", name: String(request.headers["authorization"]), tag: `${encodeURIComponent('p"w\\d x')}|${btoa('p"w\\d x')}` }));
    });
  });
  await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", () => resolve()));
  const address = api.address();
  const base = `http://127.0.0.1:${typeof address === "object" && address !== null ? address.port : 0}`;
  try {
    const result = await sdkloom("record", "getPet", "--args", '{"id":"1"}', "--config", JSON.stringify({ apiKey: 'p"w\\d x' }), "--base-url", base);
    assert.equal(result.code, 0, result.err.join("\n"));
    const text = readFileSync(join(root, "scenarios", "0003-get-pet-recorded.json"), "utf8");
    assert.doesNotMatch(text, /p\\"w|p%22w|cFwi/);
    assert.match(text, /recorded-secret%7C|recorded-secret\|/);
  } finally {
    api.closeAllConnections();
    await new Promise<void>((resolve) => api.close(() => resolve()));
  }
});
