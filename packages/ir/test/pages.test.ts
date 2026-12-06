import { test } from "node:test";
import assert from "node:assert/strict";
import type { Ir } from "../src/ir.ts";
import { needsWire, wireName, wireTypes } from "../src/pages.ts";

const STRING = { kind: "primitive", name: "string" } as const;
const field = (name: string, type: Ir["types"][number]["type"], wire?: string) => ({ name, type, optional: false, nullable: false, ...(wire === undefined ? {} : { wire }) });

test("wireName is the wire name or the field's own name", () => {
  assert.equal(wireName({ name: "replyTo", wire: "reply_to" }), "reply_to");
  assert.equal(wireName({ name: "to" }), "to");
});

test("wireTypes finds the models with renamed fields and every model that holds one", () => {
  const ir = {
    types: [
      { name: "Mail", type: { kind: "object", fields: [field("replyTo", STRING, "reply_to")] } },
      { name: "Outbox", type: { kind: "object", fields: [field("mails", { kind: "list", item: { kind: "ref", name: "Mail" } })] } },
      { name: "Choice", type: { kind: "union", discriminator: "type", variants: [{ tag: "mail", type: "Mail" }] } },
      { name: "Plain", type: { kind: "object", fields: [field("id", STRING)] } },
    ],
  } as unknown as Ir;
  const wired = wireTypes(ir);

  assert.deepEqual([...wired].sort(), ["Choice", "Mail", "Outbox"]);
  assert.equal(needsWire({ kind: "map", value: { kind: "ref", name: "Outbox" } }, wired), true);
  assert.equal(needsWire({ kind: "ref", name: "Plain" }, wired), false);
});
