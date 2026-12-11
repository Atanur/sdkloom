// The type system fixture (issue #30): the generated SDK compiles strictly and round-trips recursive types, bytes,
// unknown, date and uuid values, oneOf object variants, unknown oneOf values and oneOf bodies and results.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { generateTypeScript } from "../src/index.ts";
import { input } from "./fixture.ts";
import { typesIr } from "./types-fixture.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
const root = mkdtempSync(join(tmpdir(), "sdkloom-ts-types-"));
after(() => rmSync(root, { recursive: true, force: true }));

const files = generateTypeScript({ ...input(), ir: typesIr() }).files;
for (const [path, text] of files) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}
const models = files.get("src/models.ts") ?? "";
const client = files.get("src/client.ts") ?? "";

const sdk: any = await import(pathToFileURL(join(root, "src", "index.ts")).href);
const testing: any = await import(pathToFileURL(join(root, "src", "testing.ts")).href);

const ID = "123e4567-e89b-42d3-a456-426614174000";
const sample = (over: object = {}) => ({
  on: "2024-02-29",
  at: "2026-01-01T00:00:00.5+03:00",
  id: ID,
  data: { a: [1, { b: null }] },
  items: [null, 1, "x"],
  extra: { k: { n: 1 } },
  blob: "AQID",
  history: [],
  owner: null,
  ...over,
});

test("the types fixture generates an SDK that type-checks strictly", () => {
  writeFileSync(
    join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        noEmit: true,
        target: "es2022",
        lib: ["es2022"],
        module: "nodenext",
        moduleResolution: "nodenext",
        types: [],
        allowImportingTsExtensions: true,
        erasableSyntaxOnly: true,
        verbatimModuleSyntax: true,
        exactOptionalPropertyTypes: true,
        noUncheckedIndexedAccess: true,
        noUnusedLocals: true,
        noImplicitReturns: true,
      },
      files: [join(REPO, "types", "node.d.ts")],
      include: ["src/**/*.ts"],
    }),
  );
  const result = spawnSync(join(REPO, "node_modules", ".bin", "tsc"), ["-p", join(root, "tsconfig.json")], { stdio: "inherit" });
  assert.equal(result.status, 0);
});

test("generated models use the format decoders, base64 bytes, unknown passthrough and the unknown oneOf value", () => {
  assert.match(models, /readonly on: string;/);
  assert.match(models, /readonly blob: Uint8Array;/);
  assert.match(models, /readonly data: unknown;/);
  assert.match(models, /field\(object, "on", path, asDate,/);
  assert.match(models, /field\(object, "at", path, asDateTime,/);
  assert.match(models, /field\(object, "id", path, asUuid,/);
  assert.match(models, /field\(object, "blob", path, asBytes,/);
  assert.match(models, /field\(object, "data", path, asPresent,/);
  assert.match(models, /export type Principal = User \| Team \| string \| UnknownValue;/);
  assert.match(models, /export type Clause = Condition \| Group \| UnknownValue;/);
  assert.match(models, /if \(hasKeys\(object, \["field", "equals"\]\)\) return decodeCondition\(value, path\);/);
  assert.match(models, /if \(hasKeys\(object, \["op", "clauses"\]\)\) return decodeGroup\(value, path\);/);
  assert.match(models, /return new UnknownValue\(value\);/);
});

test("oneOf and unknown bodies and results use their decoders", () => {
  assert.match(client, /decode: decodePrincipal,/);
  assert.match(client, /decode: \(value: unknown, path: string\) => asArray\(value, path, decodeClause\),/);
  assert.match(client, /decode: asUnknown,/);
});

test("a recursive tree decodes and round-trips with nulls and absent fields", async () => {
  const { client, mock } = testing.mockClient();
  const tree = { label: "root", children: [{ label: "a", children: [], parent: null }], next: { label: "n", children: [] } };
  mock.getTree.returns(tree);
  const got = await client.getTree({ id: ID, since: "2024-02-29" });

  assert.deepEqual(got, tree);
  assert.equal(got.children[0].parent, null);
  assert.match(mock.getTree.calls[0].url, /\/trees\/123e4567-e89b-42d3-a456-426614174000\?since=2024-02-29$/);
  assert.equal(testing.examples.Tree().children.length, 0);
});

test("a recursive union decodes and an unknown variant is written back unchanged", async () => {
  const { client, mock } = testing.mockClient();
  const expr = { op: "sum", left: { op: "lit", value: 1 }, right: { op: "sum", left: { op: "lit", value: 2 }, right: { op: "lit", value: 3 } } };
  mock.evaluate.returns(expr);
  assert.deepEqual(await client.evaluate({ body: sdk.decodeExpr(expr) }), expr);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(mock.evaluate.calls[0].body)), expr);
});

test("a Sample keeps base64 bytes, unknown values, dates and uuids and sends them back byte for byte", async () => {
  const { client, mock } = testing.mockClient();
  const wire = sample({ maybe: null, blobs: ["", "AQI", "AQI="], due: "2025-12-31" });
  mock.putSample.returns(wire);
  const got = await client.putSample({ id: ID, body: sdk.decodeSample(wire) });

  assert.ok(got.blob instanceof Uint8Array);
  assert.deepEqual([...got.blob], [1, 2, 3]);
  assert.deepEqual(got.blobs.map((b: Uint8Array) => [...b]), [[], [1, 2], [1, 2]]);
  assert.deepEqual(got.data, { a: [1, { b: null }] });
  assert.deepEqual(got.items, [null, 1, "x"]);
  const sent = JSON.parse(new TextDecoder().decode(mock.putSample.calls[0].body));
  assert.equal(sent.blob, "AQID");
  assert.deepEqual(sent.blobs, ["", "AQI=", "AQI="]);
  assert.deepEqual(sent.data, { a: [1, { b: null }] });
  assert.equal(sent.on, "2024-02-29");
  assert.equal(sent.at, "2026-01-01T00:00:00.5+03:00");
});

test("a bad date, date-time, uuid or base64 value is a decode error and null for a non-nullable unknown field is too", () => {
  assert.throws(() => sdk.decodeSample(sample({ on: "2023-02-29" })), /\$\.on: expected an RFC 3339 date, got string "2023-02-29"/);
  assert.throws(() => sdk.decodeSample(sample({ at: "2026-01-01 00:00:00Z" })), /\$\.at: expected an RFC 3339 date-time/);
  assert.throws(() => sdk.decodeSample(sample({ at: "2026-01-01T24:00:00Z" })), /\$\.at: expected an RFC 3339 date-time/);
  assert.doesNotThrow(() => sdk.decodeSample(sample({ at: "2016-12-31T23:59:60z" })));
  assert.throws(() => sdk.decodeSample(sample({ id: "123e4567e89b42d3a456426614174000" })), /\$\.id: expected a UUID/);
  assert.throws(() => sdk.decodeSample(sample({ blob: "AQ-_" })), /\$\.blob: expected base64 bytes/);
  assert.throws(() => sdk.decodeSample(sample({ blob: "A" })), /\$\.blob: expected base64 bytes/);
  assert.throws(() => sdk.decodeSample(sample({ blob: "AQ=A" })), /\$\.blob: expected base64 bytes/);
  assert.throws(() => sdk.decodeSample(sample({ data: null })), /\$\.data: expected a value other than null/);
  assert.deepEqual(sdk.decodeSample(sample({ items: [null] })).items, [null]);
});

test("a oneOf result picks the object variant by its required fields and keeps what no variant matches", async () => {
  const { client, mock } = testing.mockClient();
  const user = { id: ID, email: "a@b.c" };
  const team = { id: ID, members: [ID] };

  mock.whoami.returns(user);
  assert.deepEqual(await client.whoami(), user);
  mock.whoami.returns(team);
  assert.deepEqual(await client.whoami(), team);
  mock.whoami.returns("service");
  assert.equal(await client.whoami(), "service");

  for (const raw of [{ id: ID, other: 1 }, 7, true, [1, 2]]) {
    mock.whoami.returns(raw as never);
    const got = await client.whoami();
    assert.ok(got instanceof sdk.UnknownValue);
    assert.deepEqual(got.raw, raw);
  }
});

test("oneOf bodies are sent as their JSON, an unknown value as received", async () => {
  const { client, mock } = testing.mockClient();
  const group = { op: "or", clauses: [{ field: "a", equals: "b" }, { future: 1 }] };

  mock.search.returns({ field: "a", equals: "b" });
  await client.search({ body: sdk.decodeClause(group) });
  assert.deepEqual(JSON.parse(new TextDecoder().decode(mock.search.calls[0].body)), group);

  mock.search.returns(group);
  const got = await client.search({ body: { field: "a", equals: "b" } });
  assert.equal(got.op, "or");
  assert.ok(got.clauses[1] instanceof sdk.UnknownValue);
  assert.deepEqual(got.clauses[1].raw, { future: 1 });

  mock.searchMany.returns([{ field: "a", equals: "b" }, "weird"]);
  const many = await client.searchMany({ body: [] });
  assert.ok(many[1] instanceof sdk.UnknownValue);
  assert.equal(many[1].raw, "weird");
});

test("unknown bodies and results pass any JSON value through, null included", async () => {
  const { client, mock } = testing.mockClient();

  mock.getRaw.returns(null as never);
  assert.equal(await client.getRaw(), null);
  mock.getRaw.returns({ a: [1, null] });
  assert.deepEqual(await client.getRaw(), { a: [1, null] });

  mock.putRaw.returns([null, 1, "x"]);
  assert.deepEqual(await client.putRaw({ body: { z: [1] } }), [null, 1, "x"]);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(mock.putRaw.calls[0].body)), { z: [1] });
});
