import { test } from "node:test";
import assert from "node:assert/strict";
import type { Ir } from "../src/ir.ts";
import { docCoverage, docItems, packageKind, percentOf } from "../src/doc-coverage.ts";
import { validIr } from "./fixtures.ts";

const ir = (): Ir => validIr() as unknown as Ir;

test("lists every public item with whether it is documented, grouped by kind and sorted by name", () => {
  const items = docItems(ir());
  assert.deepEqual(
    items.filter((item) => item.kind === "operation"),
    [
      { kind: "operation", name: "getOrder", documented: true },
      { kind: "operation", name: "uploadReceipt", documented: false },
    ],
  );
  assert.deepEqual(items.find((item) => item.name === "Order.note"), { kind: "field", name: "Order.note", documented: true });
  assert.deepEqual(items.find((item) => item.kind === "error"), { kind: "error", name: "NotFound", documented: false });
  assert.deepEqual([...new Set(items.map((item) => item.kind))], ["operation", "model", "field", "error"]);
});

test("an error is documented when its body model has a doc comment", () => {
  const base = ir();
  const documented: Ir = {
    ...base,
    types: [...base.types, { name: "Problem", type: { kind: "object", fields: [] }, doc: "An RFC 9457 problem." }],
    operations: base.operations.map((operation) => ({ ...operation, errors: operation.errors.map((error) => ({ ...error, type: { kind: "ref", name: "Problem" } as const })) })),
  };
  assert.equal(docItems(documented).find((item) => item.kind === "error")?.documented, true);
});

test("counts coverage per kind and in total, rounding down", () => {
  const coverage = docCoverage(ir());
  assert.deepEqual(coverage.byKind.operation, { total: 2, documented: 1 });
  assert.deepEqual(coverage.byKind.logic, { total: 0, documented: 0 });
  assert.equal(coverage.total, coverage.items.length);
  assert.equal(coverage.percent, Math.floor((coverage.documented * 100) / coverage.total));
});

test("an empty surface counts as fully documented", () => {
  assert.equal(percentOf({ total: 0, documented: 0 }), 100);
  assert.equal(percentOf({ total: 3, documented: 2 }), 66);
});

test("tells API clients from logic-only and models-only packages", () => {
  const base = ir();
  assert.equal(packageKind(base), "api");
  const logic = { name: "fee", input: [], returns: { kind: "primitive", name: "int" } as const };
  assert.equal(packageKind({ ...base, operations: [], logic: [logic] }), "logic-only");
  assert.equal(packageKind({ ...base, operations: [] }), "models-only");
});

test("the result is the same for the same IR", () => {
  assert.deepEqual(docCoverage(ir()), docCoverage(ir()));
});
