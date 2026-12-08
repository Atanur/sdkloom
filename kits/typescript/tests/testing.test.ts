// @requirement SDKL-MOCK-001
// @requirement SDKL-MOCK-002
import { test } from "node:test";
import assert from "node:assert/strict";
import { HttpRequest } from "../src/http.ts";
import { asInt64, asObject, asString, DecodeError } from "../src/models.ts";
import { FakeClock, MockTransport, OperationMock } from "../src/testing.ts";

const BASE = "http://mock.sdkloom.invalid";

const decodeOrder = (value: unknown, path: string): { id: string } => {
  const object = asObject(value, path);
  return { ...object, id: asString(object["id"], `${path}.id`) };
};

function get(path: string): HttpRequest {
  return new HttpRequest("GET", `${BASE}${path}`);
}

test("fails a request no route answers, naming method and path", async () => {
  await assert.rejects(new MockTransport().send(get("/x?y=1"), {}), /no mock for GET \/x/);
});

test("routes match path templates and record every call", async () => {
  const transport = new MockTransport();
  const route = transport.route("GET", "/orders/{id}").reply({ status: 200, json: { id: "1" } });
  const response = await transport.send(get("/orders/42"), {});

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { id: "1" });
  assert.equal(route.calls.length, 1);
  assert.equal(transport.calls[0]?.url, `${BASE}/orders/42`);
  await assert.rejects(transport.send(get("/orders/42/items"), {}), /no mock for GET \/orders\/42\/items/);
});

test("answers come in order and the last one repeats", async () => {
  const transport = new MockTransport();
  transport.route("GET", "/x").reply({ status: 503 }).reply({ status: 200 });
  const statuses: number[] = [];
  for (let index = 0; index < 3; index += 1) statuses.push((await transport.send(get("/x"), {})).status);

  assert.deepEqual(statuses, [503, 200, 200]);
});

test("a route without answers fails clearly", async () => {
  const transport = new MockTransport();
  transport.route("GET", "/orders/{id}");

  await assert.rejects(transport.send(get("/orders/1"), {}), /mock for GET \/orders\/\{id\} has no answer/);
});

test("operation mocks validate values, fail, throw and record calls", async () => {
  const transport = new MockTransport();
  const mock = new OperationMock("getOrder", transport.route("GET", "/orders/{id}"), decodeOrder);

  assert.throws(() => mock.returns({ id: 1 } as never), (error: unknown) => error instanceof DecodeError && error.path === "$.id");
  assert.equal(mock.then, mock);
  mock.returns({ id: "a" }).then.fails(404, { message: "no" }).then.throws(new Error("boom"));

  assert.deepEqual(await (await transport.send(get("/orders/1"), {})).json(), { id: "a" });
  const failed = await transport.send(get("/orders/1"), {});
  assert.equal(failed.status, 404);
  assert.deepEqual(await failed.json(), { message: "no" });
  await assert.rejects(transport.send(get("/orders/1"), {}), /boom/);
  assert.equal(mock.calls.length, 3);
});

test("when() answers only the requests it matches", async () => {
  const transport = new MockTransport();
  const mock = new OperationMock("getOrder", transport.route("GET", "/orders/{id}"), decodeOrder);
  mock.returns({ id: "normal" });
  mock.when((request) => request.url.endsWith("/special")).returns({ id: "special" });

  assert.deepEqual(await (await transport.send(get("/orders/special"), {})).json(), { id: "special" });
  assert.deepEqual(await (await transport.send(get("/orders/1"), {})).json(), { id: "normal" });
});

test("an operation mock with an encoder answers with the JSON the server sends, and when() keeps it", async () => {
  const transport = new MockTransport();
  const decodeWire = (value: unknown, path: string): { id: string } => ({ id: asString(asObject(value, path)["order_id"], `${path}.order_id`) });
  const encode = (order: { id: string }): unknown => ({ order_id: order.id });
  const mock = new OperationMock("getOrder", transport.route("GET", "/orders/{id}"), decodeWire, undefined, encode);
  mock.returns({ id: "a" });
  mock.when((request) => request.url.endsWith("/special")).returns({ id: "s" });

  assert.deepEqual(await (await transport.send(get("/orders/1"), {})).json(), { order_id: "a" });
  assert.deepEqual(await (await transport.send(get("/orders/special"), {})).json(), { order_id: "s" });
});

test("the fake clock moves only when slept or advanced", async () => {
  const clock = new FakeClock();
  assert.equal(clock.now(), 0);
  await clock.sleep(100);
  clock.advance(50);
  assert.equal(clock.now(), 150);
});

test("a route with answers beats a later one without, e.g. /users/me next to /users/{id}", async () => {
  const transport = new MockTransport();
  transport.route("GET", "/users/me").reply({ status: 200, json: { me: true } });
  const byId = transport.route("GET", "/users/{id}");

  assert.equal((await transport.send(get("/users/me"), {})).status, 200);
  await assert.rejects(transport.send(get("/users/7"), {}), /mock for GET \/users\/\{id\} has no answer/);
  byId.reply({ status: 204 });
  assert.equal((await transport.send(get("/users/me"), {})).status, 204, "the later route wins once both have answers");
});

test("a {+name} route matches one or more segments", async () => {
  const transport = new MockTransport();
  transport.route("GET", "/files/{+path}/meta").reply({ status: 200 });

  assert.equal((await transport.send(get("/files/a/b%20c/meta"), {})).status, 200);
  await assert.rejects(transport.send(get("/files/meta"), {}), /no mock/);
});

test("a mock answers with a bigint written as a JSON number and checks it against the response type", async () => {
  const decodeLedger = (value: unknown, path: string): { id: bigint } => ({ id: asInt64(asObject(value, path)["id"], `${path}.id`) });
  const transport = new MockTransport();
  new OperationMock<{ id: bigint }>("getLedger", transport.route("GET", "/ledgers/{id}"), decodeLedger).returns({ id: 9223372036854775807n });
  const response = await transport.send(get("/ledgers/1"), {});

  assert.equal(await response.text(), '{"id":9223372036854775807}');
  assert.deepEqual(decodeLedger(await response.json(), "$"), { id: 9223372036854775807n });
});

test("a text mock answers the text as text/plain, and an absent value as 204 No Content", async () => {
  const transport = new MockTransport();
  new OperationMock<string>("export", transport.route("GET", "/export"), undefined, "text").returns("id,name\r\n");
  new OperationMock<string | undefined>("latest", transport.route("GET", "/latest")).returns(undefined);
  const text = await transport.send(get("/export"), {});
  const none = await transport.send(get("/latest"), {});

  assert.equal(await text.text(), "id,name\r\n");
  assert.equal(text.header("content-type"), "text/plain; charset=utf-8");
  assert.equal(none.status, 204);
  assert.equal(new OperationMock<string>("export", transport.route("GET", "/export")).when(() => true).name, "export");
});
