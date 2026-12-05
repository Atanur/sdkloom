// A realistic payments SDK, written by us to check that sdkloom works the way an SDK author needs.

import { del, get, hmacSignature, logic, middleware, model, page, poll, post, sdk, t, union, webhook } from "@sdkloom/core";

const CURRENCIES = ["TRY", "USD", "EUR"] as const;

const Card = model("Card", { brand: t.string(), last4: t.string() });
const BankTransfer = model("BankTransfer", { iban: t.string() });
const PaymentMethod = union("PaymentMethod", "type", { card: Card, bank_transfer: BankTransfer }, { doc: "How a payment is made." });

const Payment = model(
  "Payment",
  {
    id: t.string({ doc: "Payment id, e.g. pay_123." }),
    amount: t.decimal({ doc: "Amount in the currency's main unit, e.g. 10.50." }),
    currency: t.enum(CURRENCIES),
    status: t.enum(["pending", "succeeded", "failed", "refunded"]),
    method: PaymentMethod,
    description: t.optional(t.nullable(t.string({ doc: "Free text shown on the receipt." }))),
    metadata: t.optional(t.map(t.string())),
    createdAt: t.datetime(),
  },
  { doc: "A payment." },
);

const AccountEvent = model("AccountEvent", {
  id: t.string(),
  type: t.string({ doc: "What happened, e.g. payment.succeeded." }),
});

const EventPage = model("EventPage", { events: t.list(AccountEvent) });

const PaymentEvent = model("PaymentEvent", {
  id: t.string(),
  type: t.string({ doc: "What happened, e.g. payment.succeeded." }),
  payment: Payment,
});

const Export = model("Export", {
  id: t.string(),
  status: t.enum(["pending", "running", "succeeded", "failed"]),
  url: t.optional(t.nullable(t.string({ doc: "Where to download the file once the export succeeded." }))),
});

const PaymentPage = model("PaymentPage", {
  items: t.list(Payment),
  nextCursor: t.optional(t.nullable(t.string({ doc: "Pass to listPayments to get the next page; null on the last page." }))),
});

const NewPayment = model("NewPayment", {
  amount: t.decimal(),
  currency: t.enum(CURRENCIES),
  method: PaymentMethod,
  description: t.optional(t.string()),
});

const Problem = model("Problem", { code: t.string(), message: t.string() }, { doc: "Why a request was rejected." });

const timing = middleware("timing", { doc: "Emits http.request with the status and duration of every call." }, async (req, next, ctx) => {
  const start = ctx.clock.now();
  const response = await next(req);
  ctx.emit("http.request", { operation: ctx.operation.name, status: response.status, ms: ctx.clock.now() - start });
  return response;
});

const bearer = middleware("bearer", { config: { apiKey: t.secret({ doc: "Secret API key." }) } }, async (req, next, ctx) =>
  next(req.withHeader("authorization", `Bearer ${ctx.config.apiKey}`)),
);

const retry = middleware(
  "retry",
  {
    doc: "Retries 429 and 5xx responses with exponential backoff.",
    config: { maxRetries: t.optional(t.int({ doc: "Retries for 429 and 5xx responses. Defaults to 2." })) },
  },
  async (req, next, ctx) => {
    const maxRetries = ctx.config.maxRetries ?? 2;
    let response = await next(req);
    for (let attempt = 1; attempt <= maxRetries && (response.status === 429 || response.status >= 500); attempt += 1) {
      await ctx.clock.sleep(100 * 2 ** (attempt - 1));
      ctx.emit("retry", { operation: ctx.operation.name, attempt, status: response.status });
      response = await next(req);
    }
    return response;
  },
);

const id = { id: t.string({ doc: "Payment id." }) };

/** The processing fee for an amount, the same in every language: 2.9% (3.9% outside the EU) plus 30, at least 50. */
const feeCents = logic(
  "feeCents",
  { input: { amountCents: t.int(), country: t.string(), express: t.bool() }, returns: t.int(), doc: "The fee in cents for charging amountCents to a card from country." },
  (input) => {
    if (input.amountCents < 0) throw new Error("amountCents must not be negative");
    let rate = 0.029;
    if (input.country !== "DE" && input.country !== "FR" && input.country !== "NL") rate = 0.039;
    let fee = Math.ceil(input.amountCents * rate) + 30;
    if (input.express) fee += 100;
    return Math.max(fee, 50);
  },
);

/** A display label for an amount in cents, e.g. "EUR 12.05". */
const formatAmount = logic("formatAmount", { input: { cents: t.int(), currency: t.string() }, returns: t.string() }, (input) => {
  const whole = Math.floor(input.cents / 100);
  const rest = input.cents % 100;
  return `${input.currency} ${whole}.${rest < 10 ? "0" : ""}${rest}`;
});

export default sdk("Payments", {
  doc: "Take, list and refund payments.",
  servers: { production: "https://api.payments.example.com/v1", sandbox: "https://sandbox.payments.example.com/v1" },
  use: [timing, bearer, retry],
  logic: [feeCents, formatAmount],
  apiVersions: { header: "payments-version", values: ["2025-06-01", "2026-12-01"] },
  webhooks: {
    paymentEvents: webhook({
      payload: PaymentEvent,
      doc: "Sent when a payment changes. Signed as Standard Webhooks describes.",
      signature: hmacSignature({
        header: "webhook-signature",
        encoding: "base64",
        prefix: "v1,",
        separator: " ",
        signed: "{webhook-id}.{webhook-timestamp}.{body}",
        timestamp: { header: "webhook-timestamp", toleranceSeconds: 300 },
        secret: "base64",
        secretPrefix: "whsec_",
      }),
    }),
  },
  operations: {
    createPayment: post("/payments", {
      headers: { "idempotency-key": t.optional(t.string({ doc: "Makes a retried create safe: the same key creates one payment." })) },
      body: NewPayment,
      returns: Payment,
      errors: { 402: { name: "PaymentDeclined", type: Problem }, 422: { name: "InvalidPayment", type: Problem } },
      doc: "Charges a payment method.",
    }),
    getPayment: get("/payments/{id}", { path: id, returns: Payment, errors: { 404: "PaymentNotFound" }, doc: "Returns one payment." }),
    listPayments: get("/payments", {
      query: { limit: t.optional(t.int({ doc: "At most this many payments; default 20." })), cursor: t.optional(t.string()) },
      returns: PaymentPage,
      paginate: page.cursor({ items: "items", next: "nextCursor", param: "cursor" }),
      doc: "Lists payments, newest first.",
    }),
    listEvents: get("/events", {
      query: { limit: t.optional(t.int({ doc: "At most this many events per page." })), offset: t.optional(t.int({ doc: "Events to skip." })) },
      returns: EventPage,
      paginate: page.offset({ items: "events", param: "offset", limit: "limit" }),
      doc: "Lists account events, oldest first.",
    }),
    startExport: post("/exports", {
      since: "2026-12-01",
      body: model("ExportRequest", { from: t.datetime(), to: t.datetime() }),
      returns: Export,
      wait: poll({ poll: "getExport", param: "id", from: "id", field: "status", done: ["succeeded", "failed"], intervalMs: 20, timeoutMs: 5000 }),
      doc: "Starts exporting payments to a file; startExportAndWait waits until it is ready.",
    }),
    getExport: get("/exports/{id}", { path: { id: t.string() }, returns: Export, doc: "An export and its status." }),
    searchPayments: get("/payments/search", {
      since: "2026-12-01",
      query: { q: t.string({ doc: "Words to look for in descriptions." }) },
      returns: t.list(Payment),
      paginate: page.link(),
      doc: "Payments matching the words; the Link header names the next page.",
    }),
    uploadDocument: post("/documents", {
      body: t.multipart({ doc: "The file as part \"file\", and optional text fields such as \"note\"." }),
      returns: model("StoredDocument", { key: t.string(), size: t.int() }),
      doc: "Uploads a document as multipart/form-data.",
    }),
    downloadDocument: get("/documents/{+key}", {
      path: { key: t.string({ doc: 'Where the document is stored, e.g. "2026/12/receipt.pdf"; slashes stay slashes.' }) },
      returns: t.bytes(),
      doc: "Downloads a stored document.",
    }),
    watchEvents: get("/events/stream", {
      headers: { "last-event-id": t.optional(t.string({ doc: "Resume after this event: the id of the last event received." })) },
      events: AccountEvent,
      doc: "Account events as they happen, as server-sent events.",
    }),
    refundPayment: post("/payments/{id}/refund", {
      path: id,
      returns: Payment,
      errors: { 404: "PaymentNotFound", 409: "AlreadyRefunded" },
      doc: "Refunds a payment in full.",
    }),
    cancelPayment: del("/payments/{id}", { path: id, deprecated: "Use refundPayment." }),
    downloadReceipt: get("/payments/{id}/receipt", { path: id, returns: t.bytes(), doc: "Returns the PDF receipt." }),
    uploadEvidence: post("/payments/{id}/evidence", { path: id, body: t.stream(), stability: "beta", doc: "Uploads evidence for a dispute." }),
  },
});
