// @requirement SDKL-ERR-001
// @requirement SDKL-VERSION-001
// @requirement SDKL-PIPE-001
// @requirement SDKL-HTTP-007
// @requirement SDKL-HTTP-008
// @requirement SDKL-HTTP-009
// @requirement SDKL-HTTP-010
// @requirement SDKL-HTTP-012
// @requirement SDKL-HTTP-013
// @requirement SDKL-PIPE-002
// @requirement SDKL-JSON-002
import { test } from "node:test";
import assert from "node:assert/strict";
import { callOperation, CredentialError, entry, type ClientRuntime, type Credential, type OperationSpec } from "../src/client.ts";
import { createState, systemClock, type Clock } from "../src/context.ts";
import { ApiError } from "../src/errors.ts";
import { ArgumentError, HttpRequest, HttpResponse } from "../src/http.ts";
import { MultipartForm } from "../src/multipart.ts";
import { asObject, asString, DecodeError } from "../src/models.ts";
import type { SendOptions, Transport } from "../src/transport.ts";

interface Order {
  readonly id: string;
}

class NotFoundError extends ApiError {}

const CLOCK: Clock = { now: () => 0, sleep: async () => undefined };

const GET_ORDER: OperationSpec<Order> = {
  name: "getOrder",
  method: "GET",
  path: "/orders/{id}",
  params: [
    { name: "id", in: "path" },
    { name: "expand", in: "query" },
    { name: "x-trace", in: "header" },
  ],
  result: "json",
  decode: (value, path) => {
    const object = asObject(value, path);
    return { ...object, id: asString(object["id"], `${path}.id`) };
  },
  errors: { 404: (status, body, response) => new NotFoundError(status, body, response, "NotFound") },
  use: [],
};

function json(status: number, value: unknown, headers: readonly (readonly [string, string])[] = []): HttpResponse {
  return new HttpResponse(status, headers, new TextEncoder().encode(JSON.stringify(value)));
}

function runtime(transport: Transport, overrides: Partial<ClientRuntime> = {}): ClientRuntime {
  return {
    baseUrl: "https://api.test/v1",
    transport,
    middleware: [],
    registry: {},
    userMiddleware: [],
    clock: CLOCK,
    state: createState(CLOCK),
    listeners: [],
    timeoutMs: 30_000,
    ...overrides,
  };
}

test("middleware learns which SDK it runs in from ctx.sdk", async () => {
  const seen: unknown[] = [];
  const spy = entry("spy", async (request, next, ctx) => {
    seen.push(ctx.sdk);
    return next(request);
  }, {});
  const spec = { name: "op", method: "GET", path: "/op", params: [], use: [], errors: {} } as const;
  const ok = async (): Promise<HttpResponse> => new HttpResponse(204, [], new Uint8Array());

  await callOperation(runtime(ok, { middleware: [spy], sdk: { name: "@acme/payments", version: "1.2.3", language: "typescript" } }), spec, {});
  await callOperation(runtime(ok, { middleware: [spy] }), spec, {});

  assert.deepEqual(seen, [{ name: "@acme/payments", version: "1.2.3", language: "typescript" }, { name: "", version: "", language: "typescript" }]);
});

test("builds the request from the arguments and decodes the result", async () => {
  const seen: HttpRequest[] = [];
  const transport: Transport = async (request) => {
    seen.push(request);
    return json(200, { id: "o1", extra: true });
  };
  const result = await callOperation(runtime(transport), GET_ORDER, { id: "a b", expand: ["x"], "x-trace": "t1" });

  assert.deepEqual(result.data, { id: "o1", extra: true });
  assert.equal(result.response.status, 200);
  assert.equal(seen[0]?.url, "https://api.test/v1/orders/a%20b?expand=x");
  assert.equal(seen[0]?.header("x-trace"), "t1");
  assert.equal(seen[0]?.header("accept"), "application/json");
});

test("reads each argument under its name in code and sends it under its wire name, in the path, query and headers", async () => {
  const spec: OperationSpec<unknown> = {
    name: "listReports",
    method: "GET",
    path: "/accounts/{account_id}/reports",
    params: [
      { name: "accountId", wire: "account_id", in: "path" },
      { name: "perPage", wire: "per_page", in: "query" },
      { name: "sortKeys", wire: "sort", in: "query" },
      { name: "requestId", wire: "x-request-id", in: "header" },
      { name: "plain", in: "query" },
    ],
    errors: {},
    use: [],
  };
  const seen: HttpRequest[] = [];
  const transport: Transport = async (request) => {
    seen.push(request);
    return new HttpResponse(204, [], new Uint8Array());
  };

  await callOperation(runtime(transport), spec, { accountId: "a 1", perPage: 5, sortKeys: ["name", "-date"], requestId: "r1", plain: "p", per_page: 99, account_id: "no" });
  await callOperation(runtime(transport), spec, { accountId: "a2" });

  assert.equal(seen[0]?.url, "https://api.test/v1/accounts/a%201/reports?per_page=5&sort=name&sort=-date&plain=p");
  assert.equal(seen[0]?.header("x-request-id"), "r1");
  assert.equal(seen[0]?.header("requestId"), undefined);
  assert.equal(seen[1]?.url, "https://api.test/v1/accounts/a2/reports");
  assert.equal(seen[1]?.header("x-request-id"), undefined);
});

test("sends a JSON body with its content type", async () => {
  const seen: HttpRequest[] = [];
  const spec: OperationSpec<undefined> = { name: "createOrder", method: "POST", path: "/orders", params: [], body: "json", errors: {}, use: [] };
  await callOperation(
    runtime(async (request) => {
      seen.push(request);
      return new HttpResponse(204, [], new Uint8Array());
    }),
    spec,
    { body: { amount: "1.00" } },
  );

  assert.equal(seen[0]?.header("content-type"), "application/json");
  assert.equal(new TextDecoder().decode(seen[0]?.body as Uint8Array), '{"amount":"1.00"}');
});

test("maps declared statuses to named errors and the rest to ApiError", async () => {
  const answer = (status: number): Transport => async () => json(status, { message: "no" }, [["x-request-id", "req_1"]]);

  await assert.rejects(callOperation(runtime(answer(404)), GET_ORDER, { id: "1" }), (error: unknown) => {
    assert.ok(error instanceof NotFoundError);
    assert.equal(error.status, 404);
    assert.deepEqual(error.body, { message: "no" });
    assert.equal(error.requestId, "req_1");
    assert.equal(error.retryable, false);
    return true;
  });
  await assert.rejects(callOperation(runtime(answer(503)), GET_ORDER, { id: "1" }), (error: unknown) => {
    assert.ok(error instanceof ApiError && !(error instanceof NotFoundError));
    assert.equal(error.retryable, true);
    return true;
  });
  await assert.rejects(callOperation(runtime(answer(429)), GET_ORDER, { id: "1" }), (error: unknown) => error instanceof ApiError && error.retryable);
});

test("a result that does not match the type fails with its path", async () => {
  await assert.rejects(
    callOperation(
      runtime(async () => json(200, { id: 7 })),
      GET_ORDER,
      { id: "1" },
    ),
    (error: unknown) => error instanceof DecodeError && error.path === "$.id",
  );
});

test("runs SDK, operation and user middleware in order around the transport", async () => {
  const order: string[] = [];
  const trace = (name: string) =>
    entry<{ readonly label: string }>(name, async (request, next, ctx) => {
      order.push(`${ctx.config.label}>`);
      const response = await next(request);
      order.push(`<${ctx.config.label}`);
      return response;
    }, { label: name });
  const spec: OperationSpec<Order> = { ...GET_ORDER, use: ["b"] };
  const client = runtime(
    async () => {
      order.push("transport");
      return json(200, { id: "1" });
    },
    { middleware: [trace("a")], registry: { b: trace("b") }, userMiddleware: [trace("c")] },
  );
  await callOperation(client, spec, { id: "1" });

  assert.deepEqual(order, ["a>", "b>", "c>", "transport", "<c", "<b", "<a"]);
});

test("an operation's skip leaves out the SDK-wide middleware it names", async () => {
  const order: string[] = [];
  const mark = (name: string) => entry(name, async (request, next) => {
    order.push(name);
    return next(request);
  }, {});
  const client = runtime(async () => json(200, { id: "1" }), { middleware: [mark("auth"), mark("retry")], registry: { local: mark("local") } });

  await callOperation(client, { ...GET_ORDER, use: ["local"], skip: ["auth"] }, { id: "1" });
  assert.deepEqual(order, ["retry", "local"]);
});

test("a credential given as a function is resolved before every request and reaches the middleware as text", async () => {
  let fetched = 0;
  const seen: string[] = [];
  const bearer = entry<{ readonly token: Credential }>("bearer", async (request, next, ctx) => {
    seen.push(String(ctx.config.token));
    return next(request.withHeader("authorization", `Bearer ${String(ctx.config.token)}`));
  }, {
    token: async () => {
      fetched += 1;
      return `t${fetched}`;
    },
  });
  const headers: (string | undefined)[] = [];
  const client = runtime(async (request) => {
    headers.push(request.header("authorization"));
    return json(200, { id: "1" });
  }, { middleware: [bearer] });

  await callOperation(client, GET_ORDER, { id: "1" });
  await callOperation(client, GET_ORDER, { id: "1" });
  assert.deepEqual(seen, ["t1", "t2"]);
  assert.deepEqual(headers, ["Bearer t1", "Bearer t2"]);
});

test("a failing or non-text credential provider fails the call with a CredentialError and sends nothing", async () => {
  let sent = 0;
  const make = (token: Credential) =>
    runtime(async () => {
      sent += 1;
      return json(200, { id: "1" });
    }, { middleware: [entry<{ readonly token: Credential }>("bearer", async (request, next) => next(request), { token })] });

  await assert.rejects(callOperation(make(() => Promise.reject(new Error("vault is down"))), GET_ORDER, { id: "1" }), (error: unknown) =>
    error instanceof CredentialError && error.message === "the credential token of middleware bearer failed: vault is down");
  await assert.rejects(callOperation(make((() => 42) as unknown as Credential), GET_ORDER, { id: "1" }), (error: unknown) =>
    error instanceof CredentialError && error.message === "the credential token of middleware bearer did not return text");
  assert.equal(sent, 0);
});

test("a middleware may call next more than once and sees the operation", async () => {
  let calls = 0;
  const operations: string[] = [];
  const retry = entry("retry", async (request, next, ctx) => {
    operations.push(ctx.operation.name);
    const first = await next(request);
    return first.status === 503 ? next(request) : first;
  }, {});
  const client = runtime(
    async () => {
      calls += 1;
      return calls === 1 ? json(503, {}) : json(200, { id: "1" });
    },
    { middleware: [retry] },
  );
  const result = await callOperation(client, GET_ORDER, { id: "1" });

  assert.equal(calls, 2);
  assert.equal(result.data.id, "1");
  assert.deepEqual(operations, ["getOrder"]);
});

test("a throwing event listener never breaks the call", async () => {
  const events: string[] = [];
  const emitter = entry("emitter", async (request, next, ctx) => {
    ctx.emit("custom.event", { ok: true });
    return next(request);
  }, {});
  const client = runtime(async () => json(200, { id: "1" }), {
    middleware: [emitter],
    listeners: [
      () => {
        throw new Error("listener failed");
      },
      (name) => events.push(name),
    ],
  });
  await callOperation(client, GET_ORDER, { id: "1" });

  assert.deepEqual(events, ["request.start", "sdkloom.listener_error", "custom.event", "sdkloom.listener_error", "request.end", "sdkloom.listener_error"]);
});

test("call options override timeout, signal, headers and base URL", async () => {
  const seen: { request: HttpRequest; options: SendOptions }[] = [];
  const controller = new AbortController();
  const client = runtime(async (request, options) => {
    seen.push({ request, options });
    return json(200, { id: "1" });
  });
  await callOperation(client, GET_ORDER, { id: "1" });
  await callOperation(client, GET_ORDER, { id: "1" }, { timeoutMs: 5, signal: controller.signal, headers: { "x-extra": "1" }, baseUrl: "https://other.test" });

  assert.equal(seen[0]?.options.timeoutMs, 30_000);
  assert.equal(seen[1]?.options.timeoutMs, 5);
  assert.equal(seen[1]?.options.signal, controller.signal);
  assert.equal(seen[1]?.request.header("x-extra"), "1");
  assert.equal(seen[1]?.request.url, "https://other.test/orders/1");
});

test("state entries expire after their time to live", () => {
  let now = 1_000;
  const clock: Clock = { now: () => now, sleep: async () => undefined };
  const state = createState(clock);
  state.set("token", "a", { ttlMs: 100 });
  state.set("forever", "b");

  assert.equal(state.get("token"), "a");
  now = 1_100;
  assert.equal(state.get("token"), undefined);
  assert.equal(state.get("forever"), "b");
  state.delete("forever");
  assert.equal(state.get("forever"), undefined);
  assert.equal(state.get("missing"), undefined);
});

test("setIfAbsent stores only into an absent or expired key and says whether it did", () => {
  let now = 1_000;
  const clock: Clock = { now: () => now, sleep: async () => undefined };
  const state = createState(clock);

  assert.equal(state.setIfAbsent("lease", "a", { ttlMs: 100 }), true);
  assert.equal(state.setIfAbsent("lease", "b"), false);
  assert.equal(state.get("lease"), "a");
  now = 1_100;
  assert.equal(state.setIfAbsent("lease", "c"), true);
  assert.equal(state.get("lease"), "c");
});

test("deleteIf removes a value only while it is still the expected text", () => {
  const state = createState(systemClock);
  state.set("token", "fresh");

  state.deleteIf("token", "stale");
  assert.equal(state.get("token"), "fresh");
  state.deleteIf("token", "fresh");
  assert.equal(state.get("token"), undefined);
  state.deleteIf("missing", "x");
  assert.equal(state.get("missing"), undefined);
});

test("the system clock reads real time and sleeps", async () => {
  const before = systemClock.now();
  await systemClock.sleep(5);
  assert.ok(systemClock.now() >= before);
});

test("returns bytes and stream results and passes stream bodies on unread", async () => {
  async function* upload(): AsyncGenerator<Uint8Array> {
    yield new Uint8Array([1]);
    yield new Uint8Array([2]);
  }
  const seen: HttpRequest[] = [];
  const transport: Transport = async (request) => {
    seen.push(request);
    return new HttpResponse(200, [], new Uint8Array([9, 8]));
  };
  const bytesSpec: OperationSpec<Uint8Array> = { name: "download", method: "GET", path: "/f", params: [], result: "bytes", errors: {}, use: [] };
  const streamSpec: OperationSpec<AsyncIterable<Uint8Array>> = { name: "stream", method: "POST", path: "/s", params: [], body: "stream", result: "stream", errors: {}, use: [] };

  assert.deepEqual((await callOperation(runtime(transport), bytesSpec, {})).data, new Uint8Array([9, 8]));
  const chunks: Uint8Array[] = [];
  const body = upload();
  for await (const chunk of (await callOperation(runtime(transport), streamSpec, { body })).data) chunks.push(chunk);
  assert.deepEqual(chunks, [new Uint8Array([9, 8])]);
  assert.equal(seen[1]?.body, body);
  assert.equal(seen[1]?.header("content-type"), "application/octet-stream");
});

test("an API version is sent on every request, and an operation newer than the pinned version is refused before sending", async () => {
  const { checkApiVersion } = await import("../src/client.ts");
  const version = { header: "api-version", value: "2024-06-20", values: ["2024-06-20", "2025-01-01"] };

  assert.doesNotThrow(() => checkApiVersion(version, "getOrder", "2024-06-20"));
  assert.doesNotThrow(() => checkApiVersion(version, "getOrder", undefined));
  assert.throws(() => checkApiVersion(version, "refundOrder", "2025-01-01"), (error: unknown) => error instanceof Error && error.name === "ArgumentError" && error.message === "refundOrder needs API version 2025-01-01 or later; this client uses 2024-06-20");
  assert.throws(() => checkApiVersion({ ...version, value: "1999" }, "getOrder", undefined), /unknown API version 1999; this SDK knows 2024-06-20, 2025-01-01/);
  assert.doesNotThrow(() => checkApiVersion(undefined, "getOrder", "anything"));
});

function reply(status: number, body = "", headers: readonly (readonly [string, string])[] = []): Transport {
  return async () => new HttpResponse(status, headers, new TextEncoder().encode(body));
}

const SPEC: OperationSpec<unknown> = { name: "op", method: "POST", path: "/op", params: [], errors: {}, use: [] };

test("sends a form body urlencoded, with the model's wire names sorted", async () => {
  const seen: HttpRequest[] = [];
  const transport: Transport = async (request) => {
    seen.push(request);
    return new HttpResponse(204, [], new Uint8Array());
  };
  await callOperation(runtime(transport), { ...SPEC, body: "form", encode: ((value: { grantType: string; scope: string[] }) => ({ grant_type: value.grantType, scope: value.scope })) as (value: never) => unknown }, { body: { grantType: "x y", scope: ["a", "b"] } });

  assert.equal(seen[0]?.header("content-type"), "application/x-www-form-urlencoded");
  assert.equal(new TextDecoder().decode(seen[0]?.body as Uint8Array), "grant_type=x+y&scope=a&scope=b");
});

test("contentType replaces the default of a JSON body and of bytes; accept replaces the default Accept", async () => {
  const seen: HttpRequest[] = [];
  const transport: Transport = async (request) => {
    seen.push(request);
    return new HttpResponse(204, [], new Uint8Array());
  };
  await callOperation(runtime(transport), { ...SPEC, body: "json", contentType: "application/merge-patch+json", accept: "application/vnd.api+json", result: "json", optional: true }, { body: { a: 1 } });
  await callOperation(runtime(transport), { ...SPEC, body: "bytes", contentType: "image/png" }, { body: new Uint8Array([1]) });

  assert.deepEqual([seen[0]?.header("content-type"), seen[0]?.header("accept"), seen[1]?.header("content-type")], ["application/merge-patch+json", "application/vnd.api+json", "image/png"]);
});

test("a text result asks for its media type and is the body, even when the body looks like JSON", async () => {
  const seen: HttpRequest[] = [];
  const transport: Transport = async (request) => {
    seen.push(request);
    return new HttpResponse(200, [], new TextEncoder().encode('{"a": 1}'));
  };
  const result = await callOperation(runtime(transport), { ...SPEC, method: "GET", result: "text", accept: "text/csv" }, {});

  assert.equal(result.data, '{"a": 1}');
  assert.equal(seen[0]?.header("accept"), "text/csv");
  assert.equal((await callOperation(runtime(reply(200)), { ...SPEC, result: "text" }, {})).data, "");
});

test("a 204 or an empty body is no result when optional, an empty text, and a DecodeError for a required JSON result", async () => {
  const json: OperationSpec<unknown> = { ...SPEC, result: "json" };

  assert.equal((await callOperation(runtime(reply(204)), { ...json, optional: true }, {})).data, undefined);
  assert.equal((await callOperation(runtime(reply(200)), { ...json, optional: true }, {})).data, undefined);
  assert.equal((await callOperation(runtime(reply(205, "ignored")), { ...json, optional: true }, {})).data, undefined);
  assert.deepEqual((await callOperation(runtime(reply(200, '{"a":1}')), { ...json, optional: true }, {})).data, { a: 1 });
  await assert.rejects(callOperation(runtime(reply(204)), json, {}), (error: unknown) => error instanceof DecodeError && /got none \(status 204\)/.test(error.message));
  assert.equal((await callOperation(runtime(reply(204)), SPEC, {})).data, undefined);
});

test("typed response headers come with the raw result", async () => {
  const spec: OperationSpec<unknown> = { ...SPEC, method: "HEAD", headers: [{ name: "etag", wire: "ETag", type: "string" }, { name: "left", wire: "X-Left", type: "int", optional: true }] };
  const result = await callOperation<unknown, { etag: string; left?: number }>(runtime(reply(200, "", [["etag", '"v2"'], ["x-left", "7"]])), spec, {});

  assert.deepEqual(result.headers, { etag: '"v2"', left: 7 });
  assert.deepEqual((await callOperation(runtime(reply(200)), SPEC, {})).headers, {});
  await assert.rejects(callOperation(runtime(reply(200)), spec, {}), (error: unknown) => error instanceof DecodeError);
});

test("a typed multipart body is checked before the request is sent", async () => {
  let sent = 0;
  const transport: Transport = async () => {
    sent += 1;
    return new HttpResponse(204, [], new Uint8Array());
  };
  const spec: OperationSpec<unknown> = { ...SPEC, body: "multipart", parts: [{ name: "file", file: true, contentType: "text/csv" }] };

  await assert.rejects(callOperation(runtime(transport), spec, { body: new MultipartForm() }), (error: unknown) => error instanceof ArgumentError);
  assert.equal(sent, 0);
  await callOperation(runtime(transport), spec, { body: new MultipartForm([{ name: "file", value: new Uint8Array(), filename: "a.csv" }]) });
  assert.equal(sent, 1);
});
