import { test } from "node:test";
import assert from "node:assert/strict";
import { extract } from "@sdkloom/core";
import type { ErrorResponse, Ir } from "@sdkloom/ir";
import { definition } from "../../gen-typescript/test/fixture.ts";
import { apiCoverage, describeMapping, renderCoverage } from "../src/coverage.ts";
import type { Answer, LoadedScenario } from "../src/scenarios.ts";

const { ir } = extract(definition);

const scenario = (op: string, status: number, extra: { readonly json?: unknown; readonly error?: string } = {}): LoadedScenario => ({
  id: `s-${op}-${status}`,
  name: op,
  issues: [],
  scenario: {
    id: `s-${op}-${status}`,
    name: op,
    call: { op, args: {} },
    respond: { status, ...(extra.json === undefined ? {} : { json: extra.json }) } satisfies Answer,
    expect: extra.error === undefined ? {} : { error: extra.error },
  },
});

/** The fixture's operations with the given errors added to every operation, as an API with common 401/404 mappings has. */
function withSharedErrors(errors: readonly ErrorResponse[]): Ir {
  return { ...ir, operations: ir.operations.map((operation) => ({ ...operation, errors: [...operation.errors, ...errors] })) };
}

const problemType = ir.operations.find((operation) => operation.name === "createOrder")?.errors[0]?.type;

test("operations count as tested when a scenario or a test in any language calls them", () => {
  const coverage = apiCoverage(ir, [scenario("getOrder", 404)], [
    { file: "tests/orders.test.ts", text: 'mock.createOrder.fails(422, { message: "bad" });\nawait client.countOrders();\n// client.deleteOrder({ id: "1" })' },
    { file: "tests/python/test_orders.py", text: "client.raw.download_receipt('1')\nmock.create_order.fails(422)\nclient.create_order(NewOrder())" },
    { file: "tests/java/OrdersTest.java", text: "mock.uploadReceipt().returns(null);" },
  ]);

  assert.deepEqual(coverage.untestedOperations, ["deleteOrder", "uploadReceipt"]);
  assert.equal(coverage.operations, 6);
  assert.equal(coverage.declaredErrors, 2);
  assert.deepEqual(
    coverage.errorMappings.map(({ name, statusTested }) => [name, statusTested]),
    [["NotFound", true], ["Invalid", true]],
  );
});

test("operation coverage is independent of error coverage", () => {
  const coverage = apiCoverage(ir, [], [{ file: "tests/a.test.ts", text: "await client.getOrder({ id: '1' });" }]);

  assert.deepEqual(coverage.untestedOperations, ["countOrders", "createOrder", "deleteOrder", "downloadReceipt", "uploadReceipt"]);
  assert.ok(coverage.errorMappings.every((mapping) => !mapping.statusTested && !mapping.bodyTested));
});

test("a status is tested by a mock only on a test that calls the operation", () => {
  const mocksOnly = apiCoverage(ir, [], [{ file: "tests/a.test.ts", text: "mock.getOrder.fails(404);" }]);
  assert.equal(mocksOnly.errorMappings.find((mapping) => mapping.name === "NotFound")?.statusTested, false);

  const both = apiCoverage(ir, [], [{ file: "tests/a.test.ts", text: "mock.getOrder.fails(404);\nawait client.getOrder({ id: '1' });" }]);
  assert.equal(both.errorMappings.find((mapping) => mapping.name === "NotFound")?.statusTested, true);
});

test("error-body decoding needs a typed error, answered with a body, in a scenario that expects that error", () => {
  const status = apiCoverage(ir, [scenario("createOrder", 422)], []);
  const invalid = (coverage: typeof status) => coverage.errorMappings.find((mapping) => mapping.name === "Invalid");
  assert.equal(invalid(status)?.decodesBody, true);
  assert.equal(invalid(status)?.statusTested, true);
  assert.equal(invalid(status)?.bodyTested, false);

  const unexpected = apiCoverage(ir, [scenario("createOrder", 422, { json: { message: "bad" } })], []);
  assert.equal(invalid(unexpected)?.bodyTested, false);

  const decoded = apiCoverage(ir, [scenario("createOrder", 422, { json: { message: "bad" }, error: "Invalid" })], []);
  assert.equal(invalid(decoded)?.bodyTested, true);

  // An untyped error (NotFound) has no body to decode.
  assert.equal(decoded.errorMappings.find((mapping) => mapping.name === "NotFound")?.decodesBody, false);
});

test("a test mock with a body decodes it; a mock without one, or with an empty one, does not", () => {
  const bodyOf = (call: string) => {
    const coverage = apiCoverage(ir, [], [{ file: "tests/a.test.ts", text: `${call}\nawait client.createOrder({});` }]);
    return coverage.errorMappings.find((mapping) => mapping.name === "Invalid");
  };

  assert.equal(bodyOf('mock.createOrder.fails(422, { message: "bad" });')?.bodyTested, true);
  assert.equal(bodyOf('mock.create_order.fails(422,\n  {"message": "bad"})')?.bodyTested, true);
  assert.equal(bodyOf("mock.createOrder.fails(422);")?.statusTested, true);
  assert.equal(bodyOf("mock.createOrder.fails(422);")?.bodyTested, false);
  assert.equal(bodyOf("mock.createOrder.fails(422, undefined);")?.bodyTested, false);
  assert.equal(bodyOf("mock.create_order.fails(422, None)")?.bodyTested, false);
});

test("an error declared identically by several operations is one mapping, tested once through any of them", () => {
  const shared = withSharedErrors([{ status: 401, name: "Unauthorized" }, { status: 429, name: "RateLimited" }]);
  const untested = apiCoverage(shared, [], []);

  assert.equal(untested.declaredErrors, 2 + 6 * 2);
  assert.equal(untested.errorMappings.length, 4);
  const unauthorized = untested.errorMappings.find((mapping) => mapping.name === "Unauthorized");
  assert.deepEqual(unauthorized?.operations, ["countOrders", "createOrder", "deleteOrder", "downloadReceipt", "getOrder", "uploadReceipt"]);

  const tested = apiCoverage(shared, [scenario("deleteOrder", 401)], []);
  const covered = tested.errorMappings.filter((mapping) => mapping.statusTested).map((mapping) => mapping.name);
  assert.deepEqual(covered, ["Unauthorized"]);
});

test("errors that share a status but not a name or a body type stay separate mappings", () => {
  const apart = {
    ...ir,
    operations: ir.operations.map((operation, index) => ({
      ...operation,
      errors: [{ status: 409, name: index === 0 ? "Conflict" : "Stale" }],
    })),
  };
  const mappings = apiCoverage(apart, [], []).errorMappings;
  assert.equal(mappings.length, 2);

  const sameName = {
    ...ir,
    operations: ir.operations.map((operation, index) => ({ ...operation, errors: [{ status: 409, name: "Conflict", ...(index === 0 && problemType !== undefined ? { type: problemType } : {}) }] })),
  };
  assert.equal(apiCoverage(sameName, [], []).errorMappings.length, 2);
});

test("the report separates operations, error statuses and error bodies and names a representative for shared mappings", () => {
  const shared = withSharedErrors([{ status: 401, name: "Unauthorized", ...(problemType === undefined ? {} : { type: problemType }) }]);
  const coverage = apiCoverage(shared, [scenario("getOrder", 404)], [{ file: "tests/a.test.ts", text: "await client.getOrder({ id: '1' });" }]);

  assert.deepEqual(renderCoverage(coverage), [
    "API coverage: 1/6 operations, 1/3 error statuses, 0/2 error bodies",
    "  untested operations: countOrders, createOrder, deleteOrder, downloadReceipt, uploadReceipt",
    "  8 declared errors form 3 distinct definitions; one that several operations share is tested once, through any of them",
    "  untested error statuses: 401 Unauthorized (shared by 6 operations: countOrders, createOrder, deleteOrder, downloadReceipt, getOrder, uploadReceipt; test it once, e.g. through countOrders); createOrder 422 Invalid",
    "  untested error-body decoding: 401 Unauthorized (shared by 6 operations: countOrders, createOrder, deleteOrder, downloadReceipt, getOrder, uploadReceipt; test it once, e.g. through countOrders); createOrder 422 Invalid",
  ]);
});

test("a fully covered API reports one line", () => {
  const coverage = apiCoverage(
    ir,
    ir.operations.map((operation) => scenario(operation.name, 200)).concat([scenario("getOrder", 404), scenario("createOrder", 422, { json: { message: "x" }, error: "Invalid" })]),
    [],
  );

  assert.deepEqual(renderCoverage(coverage), ["API coverage: 6/6 operations, 2/2 error statuses, 1/1 error bodies"]);
});

test("an API without errors reports 0/0 and no detail", () => {
  const none = { ...ir, operations: ir.operations.map((operation) => ({ ...operation, errors: [] })) };
  assert.deepEqual(renderCoverage(apiCoverage(none, [], [])).slice(0, 1), ["API coverage: 0/6 operations, 0/0 error statuses, 0/0 error bodies"]);
});

test("describeMapping names the operation for a single-operation error", () => {
  assert.equal(describeMapping({ status: 404, name: "NotFound", operations: ["getOrder"], decodesBody: false, statusTested: false, bodyTested: false }), "getOrder 404 NotFound");
});
