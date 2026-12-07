import { test } from "node:test";
import assert from "node:assert/strict";
import type { Field, Ir, Operation, Param, TypeNode } from "../src/ir.ts";
import { envVariable, middlewareOptions, nameWords, readmePlan } from "../src/readme.ts";

const primitive = (name: "string" | "int" | "number" | "bool" | "secret" | "datetime"): TypeNode => ({ kind: "primitive", name });
const field = (name: string, type: TypeNode, optional = false): Field => ({ name, type, optional, nullable: false });
const param = (name: string, type: TypeNode, where: Param["in"] = "query", optional = false): Param => ({ name, in: where, type, optional });
const operation = (name: string, extra: Partial<Operation> = {}): Operation => ({ name, method: "GET", path: `/${name}`, params: [], errors: [], stability: "stable", use: [], ...extra });

function api(operations: Operation[], config: Field[] = []): Ir {
  return {
    irVersion: 0,
    name: "PayLink",
    servers: [{ name: "production", url: "https://example.com" }],
    defaultServer: "production",
    use: [],
    middlewares: config.length === 0 ? [] : [{ name: "auth", config }],
    types: [],
    operations,
  };
}

test("names split into words whatever their casing", () => {
  assert.deepEqual(nameWords("apiKey"), ["api", "key"]);
  assert.deepEqual(nameWords("API_KEY"), ["api", "key"]);
  assert.deepEqual(nameWords("x-request-id"), ["x", "request", "id"]);
  assert.deepEqual(nameWords("HTTPServer2"), ["http", "server", "2"]);
  assert.deepEqual(nameWords("---"), []);
});

test("an option is read from <API>_<OPTION> in the examples", () => {
  assert.equal(envVariable(api([]), { name: "apiKey" }), "PAY_LINK_API_KEY");
  assert.equal(envVariable({ ...api([]), name: "Payments" }, { name: "apiKey" }), "PAYMENTS_API_KEY");
});

test("middleware options are listed once, in declaration order", () => {
  const ir = { ...api([], [field("apiKey", primitive("secret")), field("region", primitive("string"), true)]), middlewares: [{ name: "a", config: [field("apiKey", primitive("secret"))] }, { name: "b", config: [field("apiKey", primitive("string")), field("tenant", primitive("int"))] }] };
  assert.deepEqual(middlewareOptions(ir).map((entry) => entry.name), ["apiKey", "tenant"]);
});

test("required options become environment variables or literals; others stop the examples", () => {
  const plan = readmePlan(api([], [field("apiKey", primitive("secret")), field("retries", primitive("int")), field("verbose", primitive("bool")), field("ratio", primitive("number")), field("region", primitive("string"), true)]));

  assert.equal(plan.ready, true);
  assert.deepEqual(plan.config.map((entry) => [entry.field.name, entry.env, entry.literal?.value]), [["apiKey", "PAY_LINK_API_KEY", undefined], ["retries", undefined, 1], ["verbose", undefined, true], ["ratio", undefined, 1.5]]);
  assert.equal(plan.options.length, 5);
  assert.equal(readmePlan(api([], [field("when", primitive("datetime"))])).ready, false);
  assert.equal(readmePlan(api([], [field("scopes", { kind: "list", item: primitive("string") })])).ready, false);
});

test("examples call operations with literals for their required parameters only", () => {
  const read = operation("getInvoice", {
    params: [param("invoiceId", primitive("string"), "path"), param("revision", primitive("int"), "query"), param("expand", primitive("bool"), "query", true), param("x-trace", primitive("string"), "header")],
    returns: { kind: "ref", name: "Invoice" },
    errors: [{ status: 404, name: "NotFound" }],
  });
  const plan = readmePlan(api([read]));

  assert.deepEqual(plan.call?.args, [
    { name: "invoiceId", in: "path", literal: { type: "string", value: "example-invoice-id" } },
    { name: "revision", in: "query", literal: { type: "int", value: 1 } },
    { name: "x-trace", in: "header", literal: { type: "string", value: "example-x-trace" } },
  ]);
  assert.equal(plan.failing?.call.operation.name, "getInvoice");
  assert.equal(plan.failing?.error?.status, 404);
});

test("operations an example cannot call are skipped: bodies, event streams, deprecated ones and complex required parameters", () => {
  const skipped = [
    operation("create", { method: "POST", body: { kind: "ref", name: "New" } }),
    operation("watch", { events: primitive("string") }),
    operation("old", { deprecated: "Use getNew." }),
    operation("since", { params: [param("from", primitive("datetime"))] }),
    operation("many", { params: [param("ids", { kind: "list", item: primitive("string") })] }),
  ];
  const plan = readmePlan(api(skipped));

  assert.equal(plan.call, undefined);
  assert.equal(plan.paged, undefined);
  assert.equal(plan.failing, undefined);
});

test("the plan picks a plain call that returns a result, a paginated operation and one that declares errors", () => {
  const ping = operation("ping");
  const get = operation("getThing", { returns: primitive("string") });
  const list = operation("listThings", { returns: { kind: "ref", name: "ThingPage" }, paginate: { kind: "link" } });
  const fail = operation("failing", { errors: [{ status: 409, name: "Conflict" }] });
  const plan = readmePlan(api([ping, list, get, fail]));

  assert.equal(plan.call?.operation.name, "getThing");
  assert.equal(plan.paged?.operation.name, "listThings");
  assert.equal(plan.failing?.call.operation.name, "failing");
  assert.equal(readmePlan(api([ping])).call?.operation.name, "ping");
  assert.equal(readmePlan(api([list])).failing?.call.operation.name, "listThings");
  assert.equal(readmePlan(api([list])).failing?.error, undefined);
});
