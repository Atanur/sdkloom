// A realistic payments SDK, written by us to check that sdkloom works the way an SDK author needs.

import { del, get, head, hmacSignature, middleware, model, page, part, patch, poll, post, sdk, t, union, webhook } from "@sdkloom/core";
import { backoffMs, feeCents, feeLabel, formatAmount } from "./logic.ts";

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

// An OAuth2 token request: sent as application/x-www-form-urlencoded.
const TokenRequest = model("TokenRequest", {
  grantType: t.string({ wire: "grant_type" }),
  clientId: t.string({ wire: "client_id" }),
  scope: t.optional(t.list(t.string())),
});

const AccessToken = model("AccessToken", { accessToken: t.string({ wire: "access_token" }), expiresIn: t.int({ wire: "expires_in" }) });

const PaymentPatch = model("PaymentPatch", { description: t.optional(t.nullable(t.string())) });

const Receipt = model("Receipt", { number: t.string(), total: t.decimal() });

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

// Callers write replyTo, primaryMethod and cards; the API sends reply_to, primary_method and saved_cards.
const contact = {
  email: t.string(),
  replyTo: t.optional(t.string({ wire: "reply_to", doc: "Where replies to this customer's receipts go." })),
  primaryMethod: t.optional(t.wire("primary_method", PaymentMethod)),
  cards: t.optional(t.list(Card, { wire: "saved_cards" })),
  // A receipt copy goes to one address or to several: the API takes a string or a list of strings.
  cc: t.optional(t.oneOf(t.string(), t.list(t.string()))),
};

const Customer = model("Customer", { id: t.string({ doc: "Customer id, e.g. cus_123." }), ...contact });

const NewCustomer = model("NewCustomer", contact);

const CustomerPage = model("CustomerPage", {
  data: t.list(Customer),
  hasMore: t.bool({ wire: "has_more", doc: "True when another page follows; ask for it with after set to the last customer's id." }),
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
    // A POST or PATCH is only safe to repeat when the request carries an idempotency key.
    const repeatable = (req.method !== "POST" && req.method !== "PATCH") || req.header("idempotency-key") !== undefined;
    let response = await next(req);
    for (let attempt = 1; repeatable && attempt <= maxRetries && (response.status === 429 || response.status >= 500); attempt += 1) {
      await ctx.clock.sleep(backoffMs({ attempt }));
      ctx.emit("retry", { operation: ctx.operation.name, attempt, status: response.status });
      response = await next(req);
    }
    return response;
  },
);

const id = { id: t.string({ doc: "Payment id." }) };

export default sdk("Payments", {
  doc: "Take, list and refund payments.",
  servers: { production: "https://api.payments.example.com/v1", sandbox: "https://sandbox.payments.example.com/v1" },
  use: [timing, bearer, retry],
  logic: [feeCents, formatAmount, feeLabel, backoffMs],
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
    createCustomer: post("/customers", { body: NewCustomer, returns: Customer, doc: "Creates a customer; fields such as replyTo are sent as reply_to." }),
    listCustomers: get("/customers", {
      query: { limit: t.optional(t.int({ doc: "At most this many customers per page." })), after: t.optional(t.string({ doc: "Start after the customer with this id." })) },
      returns: CustomerPage,
      paginate: page.after({ items: "data", more: "hasMore", param: "after", id: "id" }),
      doc: "Lists customers; hasMore says whether another page follows, and the last id is the next after.",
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
      body: t.multipart({ note: part.field({ optional: true, doc: "Shown next to the document." }), file: part.file({ doc: "The document itself." }) }),
      returns: model("StoredDocument", { key: t.string(), size: t.int() }),
      doc: "Uploads a document as multipart/form-data: the file as part \"file\" and an optional text field \"note\".",
    }),
    createToken: post("/oauth/token", { form: TokenRequest, returns: AccessToken, doc: "Gets an access token; the request is sent as application/x-www-form-urlencoded." }),
    updatePayment: patch("/payments/{id}", {
      path: id,
      body: PaymentPatch,
      contentType: "application/merge-patch+json",
      returns: Payment,
      doc: "Changes a payment with a JSON merge patch (RFC 7396).",
    }),
    exportPaymentsCsv: get("/payments/export", { accept: "text/csv", returns: t.string(), doc: "Every payment as CSV text." }),
    findReceipt: get("/payments/{id}/receipt.json", { path: id, returns: t.optional(Receipt), doc: "The receipt, or no result (204 No Content) while it is not issued yet." }),
    paymentExists: head("/payments/{id}", {
      path: id,
      responseHeaders: {
        etag: t.string({ doc: "Changes whenever the payment changes." }),
        remaining: t.optional(t.int({ wire: "X-RateLimit-Remaining", doc: "Requests left in the current window." })),
      },
      doc: "Checks that a payment exists without fetching it.",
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
    listStatements: get("/accounts/{account_id}/statements", {
      path: { accountId: t.string({ wire: "account_id", doc: "The account; the path template names it account_id." }) },
      query: {
        perPage: t.optional(t.int({ wire: "per_page", doc: "At most this many statements; sent as per_page." })),
        sortOrder: t.optional(t.enum(["asc", "desc"], { wire: "sort_order", doc: "Sent as sort_order." })),
      },
      headers: { requestId: t.optional(t.string({ wire: "x-request-id", doc: "Correlates the call with your logs; sent as x-request-id." })) },
      returns: model("StatementList", { statements: t.list(t.string()) }),
      doc: "Lists an account's statements; accountId, perPage, sortOrder and requestId are sent as account_id, per_page, sort_order and x-request-id.",
    }),
  },
});
