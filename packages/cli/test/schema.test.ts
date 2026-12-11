import { test } from "node:test";
import assert from "node:assert/strict";
import { extract } from "@sdkloom/core";
import { definition } from "../../gen-typescript/test/fixture.ts";
import { schemaSamples } from "../src/schema.ts";

const { ir } = extract(definition);

test("every model and union variant gets a deterministic sample, plus an unknown variant per union", () => {
  const samples = schemaSamples(ir);

  assert.deepEqual(
    samples.map((sample) => sample.id),
    ["Bank", "Card", "NewOrder", "Order", "PaymentMethod.card", "PaymentMethod.bank", "PaymentMethod.unknown", "Problem"],
  );
  assert.deepEqual(schemaSamples(ir), samples);
});

test("samples use the values that break SDKs: unicode, long decimals, null, unknown fields", () => {
  const order = schemaSamples(ir).find((sample) => sample.id === "Order")?.value as Record<string, unknown>;

  assert.equal(order["amount"], "-12345678901234567890.10");
  assert.equal(order["note"], null);
  assert.equal(order["currency"], "TRY");
  assert.match(String(order["id"]), /ç.*🚀.*"/);
  assert.deepEqual(order["tags"], [order["id"]]);
  assert.deepEqual(order["method"], { last4: order["id"], type: "card" });
  assert.deepEqual(order["sdkloomExtra"], { nested: [1, "x", null, true] });
});

test("an unknown union variant keeps its own fields", () => {
  const unknown = schemaSamples(ir).find((sample) => sample.id === "PaymentMethod.unknown");

  assert.equal(unknown?.type, "PaymentMethod");
  assert.equal(unknown?.union, true);
  assert.deepEqual(unknown?.value, { type: "sdkloom-unknown", sdkloomExtra: { nested: [1, "x", null, true] } });
});

test("type system samples: recursion ends, new primitives get JSON values, every oneOf gets an unknown value", async () => {
  const { typesIr } = await import("../../gen-typescript/test/types-fixture.ts");
  const samples = schemaSamples(typesIr());
  const byId = new Map(samples.map((sample) => [sample.id, sample.value]));

  const tree = byId.get("Tree") as Record<string, unknown>;
  assert.deepEqual(tree["children"], []);
  assert.equal(tree["parent"], null);
  assert.equal("next" in tree, false);
  const sample = byId.get("Sample") as Record<string, unknown>;
  assert.equal(sample["on"], "2026-02-28");
  assert.equal(sample["id"], "123e4567-e89b-12d3-a456-426614174000");
  assert.equal(sample["blob"], "AP/+QQ==");
  assert.deepEqual(sample["data"], { nested: [1, "x", null, true, { "ü": 0.5 }], empty: {} });
  // Principal is a User, a Team or a string: a number is none of them. Clause is two objects: a bool is neither.
  assert.equal(byId.get("Principal.unknown"), true);
  assert.deepEqual(byId.get("Clause.Group"), { op: "and", clauses: [] });
  assert.equal(byId.get("Clause.unknown"), true);
  assert.deepEqual(samples.filter((entry) => entry.type === "Clause").map((entry) => entry.id), ["Clause.Condition", "Clause.Group", "Clause.unknown"]);
});
