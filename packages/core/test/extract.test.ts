import { test } from "node:test";
import assert from "node:assert/strict";
import { extract, get, logic, middleware, model, post, sdk, t, union } from "../src/index.ts";

const Card = model("Card", { last4: t.string() });
const Bank = model("Bank", { iban: t.string() }, { deprecated: "Use Card." });
const PaymentMethod = union("PaymentMethod", "type", { card: Card, bank: Bank });
const Order = model(
  "Order",
  {
    id: t.string({ doc: "Order id." }),
    amount: t.decimal(),
    currency: t.enum(["TRY", "USD"]),
    note: t.optional(t.nullable(t.string())),
    tags: t.list(t.string()),
    method: PaymentMethod,
  },
  { doc: "An order." },
);

const bearer = middleware("bearer", { config: { apiKey: t.secret({ doc: "API key." }) } }, async (req, next, ctx) =>
  next(req.withHeader("authorization", `Bearer ${ctx.config.apiKey}`)),
);

const Payments = sdk("Payments", {
  doc: "Payments API.",
  servers: { production: "https://api.example.com/v1", sandbox: "https://sandbox.example.com/v1" },
  use: [bearer],
  operations: {
    getOrder: get("/orders/{id}", {
      path: { id: t.string() },
      query: { expand: t.optional(t.list(t.string())) },
      returns: Order,
      errors: { 404: "NotFound" },
      doc: "Returns one order.",
    }),
    uploadReceipt: post("/orders/{id}/receipt", {
      path: { id: t.string() },
      headers: { "x-request-id": t.optional(t.string()) },
      body: t.stream(),
      stability: "beta",
      deprecated: "Use uploadDocument.",
    }),
  },
});

const STRING = { kind: "primitive", name: "string" };

test("extracts a complete IR from a definition", () => {
  const { ir } = extract(Payments);

  assert.deepEqual(ir, {
    irVersion: 0,
    name: "Payments",
    doc: "Payments API.",
    servers: [
      { name: "production", url: "https://api.example.com/v1" },
      { name: "sandbox", url: "https://sandbox.example.com/v1" },
    ],
    defaultServer: "production",
    use: ["bearer"],
    middlewares: [
      {
        name: "bearer",
        config: [{ name: "apiKey", type: { kind: "primitive", name: "secret" }, optional: false, nullable: false, doc: "API key." }],
      },
    ],
    types: [
      { name: "Bank", type: { kind: "object", fields: [{ name: "iban", type: STRING, optional: false, nullable: false }] }, deprecated: "Use Card." },
      { name: "Card", type: { kind: "object", fields: [{ name: "last4", type: STRING, optional: false, nullable: false }] } },
      {
        name: "Order",
        doc: "An order.",
        type: {
          kind: "object",
          fields: [
            { name: "id", type: STRING, optional: false, nullable: false, doc: "Order id." },
            { name: "amount", type: { kind: "primitive", name: "decimal" }, optional: false, nullable: false },
            { name: "currency", type: { kind: "enum", values: ["TRY", "USD"] }, optional: false, nullable: false },
            { name: "note", type: STRING, optional: true, nullable: true },
            { name: "tags", type: { kind: "list", item: STRING }, optional: false, nullable: false },
            { name: "method", type: { kind: "ref", name: "PaymentMethod" }, optional: false, nullable: false },
          ],
        },
      },
      {
        name: "PaymentMethod",
        type: {
          kind: "union",
          discriminator: "type",
          variants: [
            { tag: "card", type: "Card" },
            { tag: "bank", type: "Bank" },
          ],
        },
      },
    ],
    operations: [
      {
        name: "getOrder",
        method: "GET",
        path: "/orders/{id}",
        params: [
          { name: "id", in: "path", type: STRING, optional: false },
          { name: "expand", in: "query", type: { kind: "list", item: STRING }, optional: true },
        ],
        returns: { kind: "ref", name: "Order" },
        errors: [{ status: 404, name: "NotFound" }],
        stability: "stable",
        use: [],
        doc: "Returns one order.",
      },
      {
        name: "uploadReceipt",
        method: "POST",
        path: "/orders/{id}/receipt",
        params: [
          { name: "id", in: "path", type: STRING, optional: false },
          { name: "x-request-id", in: "header", type: STRING, optional: true },
        ],
        body: { kind: "primitive", name: "stream" },
        errors: [],
        stability: "beta",
        use: [],
        deprecated: "Use uploadDocument.",
      },
    ],
  });
});

test("keeps the source of every middleware for generators", () => {
  const { middlewareSources } = extract(Payments);

  assert.deepEqual([...middlewareSources.keys()], ["bearer"]);
  assert.match(middlewareSources.get("bearer") ?? "", /withHeader\("authorization"/);
});

test("uses the explicit default server", () => {
  const def = sdk("A", { servers: { prod: "https://a.example.com", local: "http://localhost:8080" }, defaultServer: "local", operations: {} });
  assert.equal(extract(def).ir.defaultServer, "local");
});

test("operation-level middleware and error types are extracted", () => {
  const Problem = model("Problem", { message: t.string() });
  const retry = middleware("retry", {}, async (req, next) => next(req));
  const def = sdk("A", {
    servers: { prod: "https://a.example.com" },
    operations: { ping: get("/ping", { use: [retry], errors: { 503: { name: "Unavailable", type: Problem } } }) },
  });
  const { ir } = extract(def);

  assert.deepEqual(ir.operations[0]?.use, ["retry"]);
  assert.deepEqual(ir.operations[0]?.errors, [{ status: 503, name: "Unavailable", type: { kind: "ref", name: "Problem" } }]);
  assert.deepEqual(
    ir.middlewares.map((entry) => entry.name),
    ["retry"],
  );
  assert.deepEqual(
    ir.types.map((entry) => entry.name),
    ["Problem"],
  );
});

test("rejects two different types with the same name", () => {
  const first = model("Order", { a: t.string() });
  const second = model("Order", { b: t.string() });
  const def = sdk("A", {
    servers: { prod: "https://a.example.com" },
    operations: { one: get("/one", { returns: first }), two: get("/two", { returns: second }) },
  });

  assert.throws(() => extract(def), /two different types are named Order/);
});

test("rejects two different middleware with the same name", () => {
  const one = middleware("auth", {}, async (req, next) => next(req));
  const two = middleware("auth", {}, async (req, next) => next(req));
  const def = sdk("A", { servers: { prod: "https://a.example.com" }, use: [one], operations: { ping: get("/ping", { use: [two] }) } });

  assert.throws(() => extract(def), /two different middleware are named auth/);
});

test("rejects optional or nullable outside fields and parameters", () => {
  const def = sdk("A", { servers: { prod: "https://a.example.com" }, operations: { ping: get("/ping", { returns: t.optional(t.string()) }) } });

  assert.throws(() => extract(def), /operations\.ping\.returns: optional and nullable are only allowed on fields and parameters/);
});

test("rejects nullable parameters", () => {
  const def = sdk("A", { servers: { prod: "https://a.example.com" }, operations: { ping: get("/ping", { query: { q: t.nullable(t.string()) } }) } });

  assert.throws(() => extract(def), /operations\.ping\.query\.q: parameters cannot be nullable; use t\.optional/);
});

test("reports IR validation issues with their paths", () => {
  const def = sdk("A", { servers: { prod: "https://a.example.com" }, operations: { ping: get("/ping/{id}", {}) } });

  assert.throws(() => extract(def), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /invalid SDK definition/);
    assert.match(error.message, /operations\[0\]\.path: \{id\} has no path parameter/);
    return true;
  });
});

test("type builders record docs and deprecations", () => {
  assert.deepEqual(t.int({ doc: "Count.", deprecated: "Use total." }).def, { kind: "primitive", name: "int", doc: "Count.", deprecated: "Use total." });
  assert.deepEqual(t.map(t.bool()).def, { kind: "map", value: { kind: "primitive", name: "bool" } });
  assert.deepEqual(
    [t.number(), t.datetime(), t.bytes()].map((type) => type.def),
    [
      { kind: "primitive", name: "number" },
      { kind: "primitive", name: "datetime" },
      { kind: "primitive", name: "bytes" },
    ],
  );
});

test("logic functions become IR entries with their inputs and result, and keep their source", () => {
  const fee = logic("feeCents", { input: { amountCents: t.int(), country: t.string() }, returns: t.int(), doc: "A fee." }, (input) => input.amountCents + input.country.length);
  const label = logic("label", { input: { ok: t.bool() }, returns: t.string() }, (input) => (input.ok ? "yes" : "no"));
  const { ir, logicSources } = extract(sdk("Shop", { servers: { production: "https://api.test" }, logic: [fee, label], operations: { ping: get("/ping") } }));

  assert.deepEqual(ir.logic, [
    {
      name: "feeCents",
      input: [
        { name: "amountCents", type: { kind: "primitive", name: "int" }, optional: false, nullable: false },
        { name: "country", type: { kind: "primitive", name: "string" }, optional: false, nullable: false },
      ],
      returns: { kind: "primitive", name: "int" },
      doc: "A fee.",
    },
    { name: "label", input: [{ name: "ok", type: { kind: "primitive", name: "bool" }, optional: false, nullable: false }], returns: { kind: "primitive", name: "string" } },
  ]);
  assert.match(logicSources.get("feeCents") ?? "", /input\.amountCents \+ input\.country\.length/);
  assert.equal(extract(sdk("Shop", { servers: { production: "https://api.test" }, operations: { ping: get("/ping") } })).ir.logic, undefined);
  assert.throws(
    () => extract(sdk("Shop", { servers: { production: "https://api.test" }, logic: [logic("bad", { input: { when: t.optional(t.int()) }, returns: t.int() }, () => 1)], operations: {} })),
    /logic\[0\]\.input\[0\]: a logic input is a required int, number, string or bool/,
  );
});

test("a field's wire name comes from its options or from t.wire, and is only kept when it differs", () => {
  const Mail = model("Mail", {
    replyTo: t.optional(t.string({ wire: "reply_to" })),
    method: t.wire("pay_method", PaymentMethod),
    cards: t.optional(t.list(Card, { wire: "saved_cards" })),
    same: t.string({ wire: "same" }),
    plain: t.string(),
  });
  const def = sdk("A", { servers: { prod: "https://a.example.com" }, operations: { send: post("/mail", { body: Mail }) } });
  const mail = extract(def).ir.types.find((named) => named.name === "Mail");

  assert.deepEqual(
    mail?.type.kind === "object" ? mail.type.fields.map((item) => [item.name, item.wire]) : [],
    [["replyTo", "reply_to"], ["method", "pay_method"], ["cards", "saved_cards"], ["same", undefined], ["plain", undefined]],
  );
});

test("rejects wire names outside model fields, two wire names on one field and clashing JSON names", () => {
  const ops = (body: ReturnType<typeof model>) => ({ send: post("/mail", { body }) });
  const wrap = (operations: Record<string, ReturnType<typeof post>>) => sdk("A", { servers: { prod: "https://a.example.com" }, operations });

  assert.throws(() => extract(wrap({ ping: get("/ping", { query: { q: t.string({ wire: "Q" }) } }) })), /operations\.ping\.query\.q: a wire name is only allowed on model fields/);
  assert.throws(() => extract(wrap({ ping: get("/ping", { returns: t.wire("x", t.string()) }) })), /operations\.ping\.returns: a wire name is only allowed on model fields/);
  assert.throws(() => extract(wrap(ops(model("Mail", { a: t.wire("x", t.string({ wire: "y" })) })))), /a field cannot have two wire names \(y and x\)/);
  assert.throws(() => extract(wrap(ops(model("Mail", { a: t.string({ wire: "b" }), b: t.string() })))), /types\[0\]\.type\.fields\[1\]\.name: JSON name b is already used by field a/);
});
