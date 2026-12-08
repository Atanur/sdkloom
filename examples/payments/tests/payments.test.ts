import { test } from "node:test";
import assert from "node:assert/strict";
import { AlreadyRefundedError, ApiError, InvalidPaymentError, PaymentDeclinedError, PaymentNotFoundError } from "../generated/typescript/src/index.ts";
import { examples, mockClient } from "../generated/typescript/src/testing.ts";

const card = { type: "card", brand: "visa", last4: "4242" } as const;

test("createPayment sends the body, the API key and the idempotency key", async () => {
  const { client, mock } = mockClient({ apiKey: "sk_test" });
  mock.createPayment.returns(examples.Payment({ id: "pay_1", amount: "10.50", status: "succeeded" }));

  const payment = await client.createPayment({ "idempotency-key": "key-1", body: { amount: "10.50", currency: "TRY", method: card } });

  assert.equal(payment.id, "pay_1");
  const request = mock.createPayment.calls[0];
  assert.equal(request?.header("authorization"), "Bearer sk_test");
  assert.equal(request?.header("idempotency-key"), "key-1");
  assert.deepEqual(JSON.parse(new TextDecoder().decode(request?.body as Uint8Array)), { amount: "10.50", currency: "TRY", method: card });
});

test("a declined payment becomes PaymentDeclinedError with the problem body", async () => {
  const { client, mock } = mockClient();
  mock.createPayment.fails(402, { code: "card_declined", message: "Insufficient funds." });

  await assert.rejects(client.createPayment({ body: { amount: "1.00", currency: "USD", method: card } }), (error: unknown) => {
    assert.ok(error instanceof PaymentDeclinedError);
    assert.equal(error.status, 402);
    assert.deepEqual(error.body, { code: "card_declined", message: "Insufficient funds." });
    assert.equal(error.retryable, false);
    return true;
  });
});

test("5xx responses are retried with backoff on the fake clock", async () => {
  const { client, mock } = mockClient();
  mock.getPayment.fails(503).then.fails(503).then.returns(examples.Payment({ id: "pay_2" }));

  const payment = await client.getPayment({ id: "pay_2" });

  assert.equal(payment.id, "pay_2");
  assert.equal(mock.getPayment.calls.length, 3);
  assert.equal(mock.clock.now(), 300);
  assert.deepEqual(
    mock.events.map((event) => event.name),
    ["request.start", "retry", "request.retry", "retry", "request.retry", "http.request", "request.end"],
  );
  assert.deepEqual(mock.events.at(-1)?.fields, { operation: "getPayment", method: "GET", path: "/payments/{id}", url: "http://mock.sdkloom.invalid/payments/pay_2", attempt: 3, status: 200, durationMs: 300 });
});

test("a 5xx POST without an idempotency key is not retried, so a payment is never charged twice", async () => {
  const { client, mock } = mockClient();
  mock.createPayment.fails(503);

  await assert.rejects(client.createPayment({ body: { amount: "1.00", currency: "USD", method: card } }), (error: unknown) => error instanceof ApiError && error.retryable);
  assert.equal(mock.createPayment.calls.length, 1);
});

test("maxRetries: 0 surfaces the retryable error immediately", async () => {
  const { client, mock } = mockClient({ maxRetries: 0 });
  mock.getPayment.fails(503);

  await assert.rejects(client.getPayment({ id: "pay_3" }), (error: unknown) => error instanceof ApiError && error.retryable);
  assert.equal(mock.getPayment.calls.length, 1);
});

test("new statuses and payment methods from the server do not break the SDK", async () => {
  const { client, mock } = mockClient();
  mock.getPayment.returns({ ...examples.Payment(), status: "disputed", method: { type: "wallet", provider: "acme" } });

  const payment = await client.getPayment({ id: "pay_4" });

  assert.equal(payment.status, "disputed");
  assert.equal(payment.method.type, "$unknown");
  if (payment.method.type === "$unknown") assert.equal(payment.method.unknownTag, "wallet");
});

test("listPayments encodes the query and returns the next cursor", async () => {
  const { client, mock } = mockClient();
  mock.listPayments.returns({ items: [examples.Payment()], nextCursor: null });

  const page = await client.listPayments({ limit: 10, cursor: "abc 1" });

  assert.equal(page.items.length, 1);
  assert.equal(page.nextCursor, null);
  assert.match(mock.listPayments.calls[0]?.url ?? "", /\/payments\?limit=10&cursor=abc\+1$/);
});

test("raw results expose the response; receipts download as bytes", async () => {
  const { client, mock } = mockClient();
  mock.refundPayment.returns(examples.Payment({ status: "refunded" }));
  mock.downloadReceipt.returns(new Uint8Array([37, 80, 68, 70]));

  const refund = await client.raw.refundPayment({ id: "pay_5" });
  assert.equal(refund.response.status, 200);
  assert.equal(refund.data.status, "refunded");
  assert.deepEqual(await client.downloadReceipt({ id: "pay_5" }), new Uint8Array([37, 80, 68, 70]));
});

test("invalid payments and refund conflicts become their named errors", async () => {
  const { client, mock } = mockClient();
  mock.createPayment.fails(422, { code: "invalid_amount", message: "Amount must be positive." });
  mock.refundPayment.fails(404, { code: "not_found", message: "No such payment." }).then.fails(409, { code: "already_refunded", message: "Refunded." });

  await assert.rejects(client.createPayment({ body: { amount: "-1.00", currency: "TRY", method: card } }), InvalidPaymentError);
  await assert.rejects(client.refundPayment({ id: "pay_6" }), PaymentNotFoundError);
  await assert.rejects(client.refundPayment({ id: "pay_6" }), AlreadyRefundedError);
});

test("evidence uploads stream the body; the deprecated cancel still works", async () => {
  const { client, mock } = mockClient();
  mock.uploadEvidence.returns(undefined);
  mock.cancelPayment.returns(undefined);

  await client.uploadEvidence({ id: "pay_7", body: new TextEncoder().encode("%PDF") });
  await client.cancelPayment({ id: "pay_7" });

  assert.equal(new TextDecoder().decode(mock.uploadEvidence.calls[0]?.body as Uint8Array), "%PDF");
  assert.equal(mock.cancelPayment.calls[0]?.method, "DELETE");
});
