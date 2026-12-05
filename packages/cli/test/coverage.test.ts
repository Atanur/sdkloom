import { test } from "node:test";
import assert from "node:assert/strict";
import { extract } from "@sdkloom/core";
import { definition } from "../../gen-typescript/test/fixture.ts";
import { apiCoverage, renderCoverage } from "../src/coverage.ts";
import type { LoadedScenario } from "../src/scenarios.ts";

const { ir } = extract(definition);

const scenario = (op: string, status: number): LoadedScenario => ({
  id: `s-${op}`,
  name: op,
  issues: [],
  scenario: { id: `s-${op}`, name: op, call: { op, args: {} }, respond: { status }, expect: {} },
});

test("operations and declared errors count as tested when a scenario or a test in any language exercises them", () => {
  const coverage = apiCoverage(ir, [scenario("getOrder", 404)], [
    { file: "tests/orders.test.ts", text: 'mock.createOrder.fails(422, { message: "bad" });\nawait client.countOrders();\n// client.deleteOrder({ id: "1" })' },
    { file: "tests/python/test_orders.py", text: "client.raw.download_receipt('1')\nmock.create_order.fails(422)\nclient.create_order(NewOrder())" },
    { file: "tests/java/OrdersTest.java", text: "mock.uploadReceipt().returns(null);" },
  ]);

  assert.deepEqual(coverage.untestedOperations, ["deleteOrder", "uploadReceipt"]);
  assert.deepEqual(coverage.untestedErrors, []);
  assert.equal(coverage.operations, 6);
  assert.equal(coverage.errors, 2);
});

test("the report names what is not tested", () => {
  const coverage = apiCoverage(ir, [], [{ file: "tests/a.test.ts", text: "await client.getOrder({ id: '1' });" }]);

  assert.deepEqual(renderCoverage(coverage), [
    "API coverage: 1/6 operations, 0/2 declared errors",
    "  untested operations: countOrders, createOrder, deleteOrder, downloadReceipt, uploadReceipt",
    "  untested errors: createOrder 422 Invalid, getOrder 404 NotFound",
  ]);
});
