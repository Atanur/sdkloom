// Writes the generated SDK to a temporary directory, type-checks it strictly and runs it.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { generateTypeScript } from "../src/index.ts";
import { input } from "./fixture.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
const root = mkdtempSync(join(tmpdir(), "sdkloom-ts-"));
after(() => rmSync(root, { recursive: true, force: true }));

for (const [path, text] of generateTypeScript(input()).files) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

const sdk: any = await import(pathToFileURL(join(root, "src", "index.ts")).href);
const testing: any = await import(pathToFileURL(join(root, "src", "testing.ts")).href);

test("the generated SDK type-checks with strict settings", () => {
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

test("calls an operation through middleware and decodes the result", async () => {
  const { client, mock } = testing.mockClient();
  mock.getOrder.returns(testing.examples.Order({ id: "o1" }));
  const order = await client.getOrder({ id: "o 1", expand: ["a"] });

  assert.equal(order.id, "o1");
  assert.match(mock.getOrder.calls[0].url, /\/orders\/o%201\?expand=a$/);
  assert.equal(mock.getOrder.calls[0].header("authorization"), "Bearer test");
});

test("keeps unknown fields, enum values and union variants", async () => {
  const { client, mock } = testing.mockClient();
  mock.getOrder.returns({ ...testing.examples.Order(), currency: "EUR", brandNew: 1, method: { type: "crypto", wallet: "w" } });
  const order = await client.getOrder({ id: "1" });

  assert.equal(order.currency, "EUR");
  assert.equal(order.brandNew, 1);
  assert.equal(order.method.type, "$unknown");
  assert.equal(order.method.unknownTag, "crypto");
  assert.deepEqual(order.method.raw, { type: "crypto", wallet: "w" });
});

test("maps declared statuses to named errors", async () => {
  const { client, mock } = testing.mockClient();
  mock.getOrder.fails(404, { message: "no" });
  mock.createOrder.fails(422, { message: "bad" });

  await assert.rejects(client.getOrder({ id: "1" }), (error: unknown) => error instanceof sdk.NotFoundError && error instanceof sdk.ApiError);
  await assert.rejects(client.createOrder({ body: { amount: "1.00", currency: "TRY" } }), (error: unknown) => error instanceof sdk.InvalidError);
});

test("operation middleware runs and emits events", async () => {
  const { client, mock } = testing.mockClient();
  mock.getOrder.fails(503).then.returns(testing.examples.Order());
  await client.getOrder({ id: "1" });

  assert.equal(mock.getOrder.calls.length, 2);
  assert.deepEqual(
    mock.events.map((event: { name: string }) => event.name),
    ["retry"],
  );
});

test("supports void, stream, bytes and primitive operations and raw results", async () => {
  const { client, mock } = testing.mockClient();
  mock.deleteOrder.returns(undefined);
  mock.uploadReceipt.returns(undefined);
  mock.downloadReceipt.returns(new Uint8Array([1, 2]));
  mock.countOrders.returns(3);

  const warnings: unknown[] = [];
  const original = console.warn;
  console.warn = (...values: unknown[]) => void warnings.push(values.join(" "));
  try {
    assert.equal(await client.deleteOrder({ id: "1" }), undefined);
    await client.deleteOrder({ id: "2" });
  } finally {
    console.warn = original;
  }
  assert.deepEqual(warnings, ["deleteOrder is deprecated: Orders cannot be deleted any more."]);
  async function* body(): AsyncGenerator<Uint8Array> {
    yield new Uint8Array([7]);
  }
  await client.uploadReceipt({ id: "1", "x-request-id": "r1", body: body() });
  assert.deepEqual(mock.uploadReceipt.calls[0].body, new Uint8Array([7]));
  assert.equal(mock.uploadReceipt.calls[0].header("x-request-id"), "r1");
  assert.deepEqual(await client.downloadReceipt({ id: "1" }), new Uint8Array([1, 2]));
  assert.equal(await client.countOrders(), 3);
  assert.throws(() => mock.countOrders.returns("x"), /\$: expected an integer/);
  assert.equal((await client.raw.countOrders()).response.status, 200);
});

test("an operation without an answer fails clearly", async () => {
  const { client } = testing.mockClient();
  await assert.rejects(client.countOrders(), /mock for GET \/orders\/count has no answer/);
});
