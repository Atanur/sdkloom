import { test } from "node:test";
import assert from "node:assert/strict";
import type { Ir } from "../src/ir.ts";
import { objectVariants } from "../src/one-of.ts";
import { infiniteTypes, isRecursive, recursiveField } from "../src/recursion.ts";
import { validIr } from "./fixtures.ts";

const STRING = { kind: "primitive", name: "string" } as const;
const ref = (name: string) => ({ kind: "ref", name }) as const;
const field = (name: string, type: unknown, extra: object = {}) => ({ name, type, optional: false, nullable: false, ...extra });

function irWith(types: readonly object[]): Ir {
  const ir = validIr();
  ir["types"].push(...types);
  return ir as Ir;
}

test("recursiveField marks the fields that close a cycle of values held in place", () => {
  const ir = irWith([
    { name: "Node", type: { kind: "object", fields: [field("value", STRING), field("next", ref("Node"), { optional: true }), field("children", { kind: "list", item: ref("Node") })] } },
    { name: "A", type: { kind: "object", fields: [field("b", ref("B"), { nullable: true })] } },
    { name: "B", type: { kind: "object", fields: [field("a", ref("A"), { optional: true }), field("card", ref("Card"))] } },
  ]);
  const fields = (name: string) => (ir.types.find((named) => named.name === name)?.type as unknown as { fields: { name: string; type: never }[] }).fields;
  const [value, next, children] = fields("Node");
  assert.equal(recursiveField(ir, "Node", value as never), false);
  assert.equal(recursiveField(ir, "Node", next as never), true);
  // A list is an indirection already.
  assert.equal(recursiveField(ir, "Node", children as never), false);
  assert.equal(recursiveField(ir, "A", fields("A")[0] as never), true);
  assert.equal(recursiveField(ir, "B", fields("B")[0] as never), true);
  assert.equal(recursiveField(ir, "B", fields("B")[1] as never), false);
  assert.equal(isRecursive(ir, "Node"), true);
  assert.equal(isRecursive(ir, "A"), true);
  assert.equal(isRecursive(ir, "Card"), false);
  assert.deepEqual(infiniteTypes(ir.types), []);
});

test("a cycle through a union variant is recursive too", () => {
  const ir = irWith([
    { name: "Leaf", type: { kind: "object", fields: [field("value", STRING)] } },
    { name: "Branch", type: { kind: "object", fields: [field("left", ref("Tree")), field("right", ref("Tree"))] } },
    { name: "Tree", type: { kind: "union", discriminator: "kind", variants: [{ tag: "leaf", type: "Leaf" }, { tag: "branch", type: "Branch" }] } },
  ]);
  const branch = ir.types.find((named) => named.name === "Branch")?.type as unknown as { fields: never[] };
  assert.equal(recursiveField(ir, "Branch", branch.fields[0] as never), true);
  assert.deepEqual(infiniteTypes(ir.types), []);
});

test("objectVariants lists object variants with the JSON names of their required fields", () => {
  const ir = irWith([
    { name: "User", type: { kind: "object", fields: [field("id", STRING), field("email", STRING, { wire: "e_mail" }), field("nick", STRING, { optional: true })] } },
    { name: "Either", type: { kind: "oneOf", variants: [STRING, ref("User"), ref("PaymentMethod")] } },
  ]);
  const either = ir.types.find((named) => named.name === "Either")?.type as never;
  assert.deepEqual(objectVariants(ir, either), [
    { variant: ref("User"), required: ["id", "e_mail"] },
    { variant: ref("PaymentMethod"), required: ["type"] },
  ]);
});
