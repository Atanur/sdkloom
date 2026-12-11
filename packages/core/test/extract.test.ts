import { test } from "node:test";
import assert from "node:assert/strict";
import { extract, get, head, logic, middleware, model, options, page, part, patch, poll, post, sdk, t, union, type ModelType, type Type } from "../src/index.ts";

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

test("rejects a result that is both optional and nullable, and optional or nullable inside one", () => {
  const optional = sdk("A", { servers: { prod: "https://a.example.com" }, operations: { ping: get("/ping", { returns: t.optional(t.nullable(t.string())) }) } });
  const inside = sdk("A", { servers: { prod: "https://a.example.com" }, operations: { ping: get("/ping", { returns: t.list(t.nullable(t.string())) }) } });
  const wired = sdk("A", { servers: { prod: "https://a.example.com" }, operations: { ping: get("/ping", { returns: t.wire("x", t.string()) }) } });

  assert.throws(() => extract(optional), /operations\.ping\.returns: a result is either optional \(no content\) or nullable/);
  assert.throws(() => extract(inside), /operations\.ping\.returns\[\]: optional and nullable are only allowed on fields and parameters/);
  assert.throws(() => extract(wired), /operations\.ping\.returns: a wire name is only allowed on model fields/);
});

test("a nullable result keeps its base type and sets returnsNullable", () => {
  const Pet = model("Pet", { id: t.string() });
  const def = sdk("A", { servers: { prod: "https://a.example.com" }, operations: { find: get("/find", { returns: t.nullable(Pet) }), plain: get("/plain", { returns: Pet }) } });

  const { ir } = extract(def);

  assert.deepEqual(ir.operations.find((operation) => operation.name === "find")?.returns, { kind: "ref", name: "Pet" });
  assert.equal(ir.operations.find((operation) => operation.name === "find")?.returnsNullable, true);
  assert.equal("returnsNullable" in (ir.operations.find((operation) => operation.name === "plain") ?? {}), false);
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

test("a parameter's wire name comes from its options or from t.wire, in every location, and is only kept when it differs", () => {
  const def = sdk("A", {
    servers: { prod: "https://a.example.com" },
    operations: {
      list: get("/shops/{shop_id}/items", {
        path: { shopId: t.string({ wire: "shop_id" }) },
        query: { perPage: t.optional(t.int({ wire: "per_page" })), tags: t.optional(t.wire("tag", t.list(t.string()))), page: t.int({ wire: "page" }) },
        headers: { requestId: t.optional(t.string({ wire: "x-request-id" })), trace: t.wire("x-trace", t.string({ doc: "Trace id." })) },
      }),
    },
  });
  const params = extract(def).ir.operations[0]?.params ?? [];

  assert.deepEqual(
    params.map((param) => [param.in, param.name, param.wire, param.optional]),
    [["path", "shopId", "shop_id", false], ["query", "perPage", "per_page", true], ["query", "tags", "tag", true], ["query", "page", undefined, false], ["header", "requestId", "x-request-id", true], ["header", "trace", "x-trace", false]],
  );
  assert.equal(params[5]?.doc, "Trace id.");
});

test("rejects wire names outside model fields and parameters, two wire names on one field and clashing JSON names", () => {
  const ops = (body: ReturnType<typeof model>) => ({ send: post("/mail", { body }) });
  const wrap = (operations: Record<string, ReturnType<typeof post>>) => sdk("A", { servers: { prod: "https://a.example.com" }, operations });

  assert.throws(() => extract(wrap({ ping: get("/ping", { query: { q: t.wire("a", t.string({ wire: "b" })) } }) })), /a field cannot have two wire names \(b and a\)/);
  assert.throws(() => extract(wrap({ ping: get("/ping", { returns: t.wire("x", t.string()) }) })), /operations\.ping\.returns: a wire name is only allowed on model fields/);
  assert.throws(() => extract(wrap(ops(model("Mail", { a: t.wire("x", t.string({ wire: "y" })) })))), /a field cannot have two wire names \(y and x\)/);
  assert.throws(() => extract(wrap(ops(model("Mail", { a: t.string({ wire: "b" }), b: t.string() })))), /types\[0\]\.type\.fields\[1\]\.name: JSON name b is already used by field a/);
});

test("t.oneOf becomes a named type that fields refer to, named after its variants unless named", () => {
  const Mail = model("Mail", {
    to: t.oneOf(t.string(), t.list(t.string())),
    cc: t.optional(t.oneOf(t.string(), t.list(t.string()))),
    size: t.oneOf(t.int(), t.bool(), Card, { name: "Size", doc: "A count, a switch or a card." }),
    many: t.list(t.oneOf(t.string(), t.map(t.string()))),
  });
  const { ir } = extract(sdk("A", { servers: { prod: "https://a.example.com" }, operations: { send: post("/mail", { body: Mail }) } }));
  const oneOfs = ir.types.filter((named) => named.type.kind === "oneOf");

  assert.deepEqual(oneOfs.map((named) => named.name), ["Size", "StringOrStringList", "StringOrStringMap"]);
  assert.deepEqual(oneOfs[1]?.type, { kind: "oneOf", variants: [STRING, { kind: "list", item: STRING }] });
  assert.equal(oneOfs[0]?.doc, "A count, a switch or a card.");
  assert.deepEqual(oneOfs[0]?.type, { kind: "oneOf", variants: [{ kind: "primitive", name: "int" }, { kind: "primitive", name: "bool" }, { kind: "ref", name: "Card" }] });
  const mail = ir.types.find((named) => named.name === "Mail");
  assert.deepEqual(mail?.type.kind === "object" ? mail.type.fields.slice(0, 2).map((item) => item.type) : [], [{ kind: "ref", name: "StringOrStringList" }, { kind: "ref", name: "StringOrStringList" }]);
});

test("rejects a oneOf that clashes with another type, has variants of one JSON kind, or is used outside a model field", () => {
  const wrap = (body: ReturnType<typeof model>, extra: Record<string, ReturnType<typeof post>> = {}) => sdk("A", { servers: { prod: "https://a.example.com" }, operations: { send: post("/mail", { body }), ...extra } });

  assert.throws(() => extract(wrap(model("Mail", { a: t.oneOf(t.string(), t.int(), { name: "Card" }), b: Card }))), /two different types are named Card/);
  assert.throws(() => extract(wrap(model("Mail", { a: t.oneOf(t.string(), t.int(), { name: "X" }), b: t.oneOf(t.string(), t.bool(), { name: "X" }) }))), /two different types are named X/);
  assert.throws(() => extract(wrap(model("Mail", { a: t.oneOf(t.string(), t.secret()) }))), /variants 0 and 1 are both a JSON string/);
  assert.throws(() => extract(wrap(model("Mail", { a: t.oneOf(t.int(), t.number()) }))), /both a JSON number/);
  assert.throws(() => extract(wrap(model("Mail", { a: t.oneOf(Card, t.map(t.string())) }))), /a map would match any object/);
  assert.throws(() => extract(wrap(model("Mail", { a: t.oneOf(t.string(), t.decimal()) }))), /decimal cannot be a oneOf variant/);
  assert.throws(() => extract(wrap(model("Mail", { a: t.oneOf(t.string(), t.oneOf(t.int(), t.bool())) }))), /a oneOf cannot be a oneOf variant|oneOf variant/);
  assert.throws(() => extract(wrap(model("Mail", { a: t.oneOf(t.string(), t.optional(t.int())) }))), /a oneOf variant cannot be optional, nullable or have a wire name/);
  assert.throws(() => extract(sdk("A", { servers: { prod: "https://a.example.com" }, operations: { ping: get("/ping", { returns: model("R", { a: t.string() }), query: { q: t.oneOf(t.string(), t.int()) } }) } })), /is a oneOf, which is only allowed as the type of a model field or an operation body or result/);
});

test("a oneOf can be an operation body or result, and have several object variants told apart by required fields", () => {
  const User = model("User", { id: t.string(), email: t.string() });
  const Team = model("Team", { id: t.string(), members: t.list(t.string()) });
  const Principal = t.oneOf(User, Team, t.string(), { name: "Principal" });
  const { ir } = extract(sdk("A", { servers: { prod: "https://a.example.com" }, operations: { whoami: get("/me", { returns: Principal }), act: post("/act", { body: Principal, returns: t.list(Principal) }) } }));
  const principal = { kind: "ref", name: "Principal" };

  assert.deepEqual(ir.operations[0]?.returns, principal);
  assert.deepEqual(ir.operations[1]?.body, principal);
  assert.deepEqual(ir.operations[1]?.returns, { kind: "list", item: principal });
  assert.deepEqual(ir.types.find((named) => named.name === "Principal")?.type, { kind: "oneOf", variants: [{ kind: "ref", name: "User" }, { kind: "ref", name: "Team" }, STRING] });
  // Team's required fields include all of User's? No: User needs email, Team needs members. Same required fields would hide the second.
  assert.throws(() => extract(sdk("A", { servers: { prod: "https://a.example.com" }, operations: { x: get("/x", { returns: t.oneOf(User, model("Admin", { id: t.string(), email: t.string(), level: t.int() })) }) } })), /variant 0 matches every object variant 1 matches \(it requires email, id\)/);
});

test("t.lazy() lets a model refer to itself or to a model declared later", () => {
  interface TreeNode {
    readonly label: string;
    readonly children: readonly TreeNode[];
    readonly parent: TreeNode | null | undefined;
  }
  const Tree: ModelType<TreeNode> = model("Tree", {
    label: t.string(),
    children: t.list(t.lazy(() => Tree)),
    parent: t.optional(t.nullable(t.lazy(() => Tree))),
  });
  // Mutual recursion: Folder holds Files, a File points back to its Folder.
  const Folder: Type<unknown> = model("Folder", { name: t.string(), files: t.list(t.lazy(() => File)) });
  const File = model("File", { name: t.string(), folder: t.optional(t.lazy(() => Folder)), metadata: t.unknown(), on: t.date(), id: t.uuid(), blob: t.bytes() });
  const { ir } = extract(sdk("A", { servers: { prod: "https://a.example.com" }, operations: { tree: get("/tree", { returns: Tree }), folder: post("/folders", { body: t.lazy(() => Folder), returns: Folder }) } }));
  const tree = ir.types.find((named) => named.name === "Tree");
  const self = { kind: "ref", name: "Tree" };

  assert.deepEqual(tree?.type, {
    kind: "object",
    fields: [
      { name: "label", type: STRING, optional: false, nullable: false },
      { name: "children", type: { kind: "list", item: self }, optional: false, nullable: false },
      { name: "parent", type: self, optional: true, nullable: true },
    ],
  });
  assert.deepEqual(ir.types.map((named) => named.name), ["File", "Folder", "Tree"]);
  assert.deepEqual(ir.operations[1]?.body, { kind: "ref", name: "Folder" });
  const file = ir.types.find((named) => named.name === "File");
  assert.deepEqual(file?.type.kind === "object" ? file.type.fields.slice(2).map((item) => item.type) : [], ["unknown", "date", "uuid", "bytes"].map((name) => ({ kind: "primitive", name })));
  const Loop: Type<unknown> = model("Loop", { next: t.lazy(() => Loop) });
  assert.throws(() => extract(sdk("A", { servers: { prod: "https://a.example.com" }, operations: { x: get("/x", { returns: Loop }) } })), /refers to itself through required fields only/);
});

test("t.int64() is the int64 primitive in a model field, a parameter and a body", () => {
  const Ledger = model("Ledger", { id: t.int64(), floor: t.optional(t.int64()) });
  const { ir } = extract(
    sdk("A", { servers: { prod: "https://a.example.com" }, operations: { find: get("/ledgers/{id}", { path: { id: t.int64() }, returns: Ledger }) } }),
  );
  const int64 = { kind: "primitive", name: "int64" };

  assert.deepEqual(ir.operations[0]?.params[0]?.type, int64);
  assert.deepEqual(ir.types.find((named) => named.name === "Ledger")?.type, {
    kind: "object",
    fields: [
      { name: "id", type: int64, optional: false, nullable: false },
      { name: "floor", type: int64, optional: true, nullable: false },
    ],
  });
});

test("page.cursor sets a query parameter, or a body field named by a dotted path", () => {
  assert.deepEqual(page.cursor({ items: "data", next: "next", param: "cursor" }), { kind: "cursor", items: "data", next: "next", param: "cursor" });
  assert.deepEqual(page.cursor({ items: "data", next: "next", body: "variables.after" }), { kind: "cursor", items: "data", next: "next", param: "variables.after", in: "body" });
});

test("poll keeps the id parameter and defaults the timing", () => {
  assert.deepEqual(poll({ poll: "getRun", param: "runId", from: "id", field: "status", done: ["completed"] }), {
    poll: "getRun",
    param: "runId",
    from: "id",
    field: "status",
    done: ["completed"],
    intervalMs: 1000,
    timeoutMs: 600_000,
  });
});

test("a body cursor and a poll over several path parameters and an int id reach the IR", () => {
  const Request = model("Request", { query: t.string(), variables: model("Variables", { after: t.optional(t.string()) }) });
  const Page = model("RequestPage", { items: t.list(t.string()), next: t.optional(t.string()) });
  const Run = model("Run", { id: t.int(), status: t.string() });
  const { ir } = extract(
    sdk("Runs", {
      servers: { production: "https://api.example.com" },
      operations: {
        search: post("/search", { body: Request, returns: Page, paginate: page.cursor({ items: "items", next: "next", body: "variables.after" }) }),
        startRun: post("/repos/{owner}/{repo}/runs", {
          path: { owner: t.string(), repo: t.string() },
          returns: Run,
          wait: poll({ poll: "getRun", param: "runId", from: "id", field: "status", done: ["completed"] }),
        }),
        getRun: get("/repos/{owner}/{repo}/runs/{runId}", { path: { owner: t.string(), repo: t.string(), runId: t.int() }, returns: Run }),
      },
    }),
  );

  assert.deepEqual(ir.operations.find((operation) => operation.name === "search")?.paginate, { kind: "cursor", items: "items", next: "next", param: "variables.after", in: "body" });
  assert.equal(ir.operations.find((operation) => operation.name === "startRun")?.wait?.param, "runId");
});

const Token = model("TokenRequest", { grantType: t.wire("grant_type", t.string()), scope: t.optional(t.list(t.string())) });

function operationsOf(operations: Parameters<typeof sdk>[1]["operations"]) {
  return extract(sdk("Http", { servers: { production: "https://api.example.com" }, operations })).ir.operations;
}

test("HEAD and OPTIONS helpers, typed response headers and an optional result", () => {
  const [exists, allowed, list] = operationsOf({
    exists: head("/files/{id}", { path: { id: t.string() }, responseHeaders: { etag: t.string(), remaining: t.optional(t.int({ wire: "X-RateLimit-Remaining" })) } }),
    allowed: options("/files"),
    list: get("/files/latest", { returns: t.optional(Order) }),
  });
  assert.equal(exists?.method, "HEAD");
  assert.deepEqual(exists?.responseHeaders, [
    { name: "etag", type: { kind: "primitive", name: "string" }, optional: false },
    { name: "remaining", wire: "X-RateLimit-Remaining", type: { kind: "primitive", name: "int" }, optional: true },
  ]);
  assert.equal(allowed?.method, "OPTIONS");
  assert.equal(list?.returnsOptional, true);
  assert.deepEqual(list?.returns, { kind: "ref", name: "Order" });
  assert.equal("returnsOptional" in (exists ?? {}), false);
});

test("form bodies, a custom content type and a text result", () => {
  const [token, patchOrder, report] = operationsOf({
    token: post("/oauth/token", { form: Token, returns: Order }),
    patchOrder: patch("/orders/{id}", { path: { id: t.string() }, body: Order, contentType: "application/merge-patch+json", returns: Order }),
    report: get("/report", { accept: "text/csv", returns: t.string() }),
  });
  assert.equal(token?.form, true);
  assert.deepEqual(token?.body, { kind: "ref", name: "TokenRequest" });
  assert.equal(patchOrder?.contentType, "application/merge-patch+json");
  assert.equal(report?.accept, "text/csv");
  assert.equal("form" in (patchOrder ?? {}), false);
});

test("a body and a form together, a result that is optional and nullable, or a nullable header, are refused", () => {
  assert.throws(() => operationsOf({ both: post("/x", { body: Order, form: Token }) }), /either a body or a form/);
  assert.throws(() => operationsOf({ both: get("/x", { returns: t.optional(t.nullable(t.string())) }) }), /either optional \(no content\) or nullable/);
  assert.throws(() => operationsOf({ nullable: get("/x", { responseHeaders: { etag: t.nullable(t.string()) } }) }), /cannot be nullable/);
});

test("t.multipart() is untyped, t.multipart({...}) lists its parts in order", () => {
  const [plain, typed] = operationsOf({
    plain: post("/a", { body: t.multipart() }),
    typed: post("/b", { body: t.multipart({ note: part.field({ optional: true, doc: "A note." }), upload: part.file({ contentType: "text/csv" }) }) }),
  });
  assert.deepEqual(plain?.body, { kind: "primitive", name: "multipart" });
  assert.equal("multipart" in (plain ?? {}), false);
  assert.deepEqual(typed?.multipart, [
    { name: "note", file: false, optional: true, doc: "A note." },
    { name: "upload", file: true, optional: false, contentType: "text/csv" },
  ]);
});

test("an operation's auth skips the authentication middleware it does not name and adds the others to use", () => {
  const apiKey = middleware("apiKey", { auth: true, config: { key: t.secret() } }, async (req, next) => next(req));
  const oauth = middleware("oauth", { auth: true, config: { token: t.credential() } }, async (req, next) => next(req));
  const retry = middleware("retry", {}, async (req, next) => next(req));
  const def = sdk("A", {
    servers: { prod: "https://a.example.com" },
    use: [apiKey, retry],
    operations: {
      health: get("/health", { auth: [] }),
      either: get("/either", { auth: [[apiKey], [oauth]] }),
      noRetry: get("/no-retry", { skip: [retry] }),
      plain: get("/plain"),
    },
  });
  const { ir } = extract(def);
  const byName = new Map(ir.operations.map((operation) => [operation.name, operation]));

  assert.deepEqual(byName.get("health"), { ...byName.get("health"), use: [], skip: ["apiKey"], auth: [] });
  assert.deepEqual([byName.get("either")?.use, byName.get("either")?.skip, byName.get("either")?.auth], [["oauth"], undefined, [["apiKey"], ["oauth"]]]);
  assert.deepEqual([byName.get("noRetry")?.skip, byName.get("noRetry")?.auth], [["retry"], undefined]);
  assert.equal("skip" in (byName.get("plain") ?? {}), false);
  assert.equal(ir.middlewares.find((entry) => entry.name === "oauth")?.auth, true);
  assert.equal(ir.middlewares.find((entry) => entry.name === "retry")?.auth, undefined);
  assert.deepEqual(ir.middlewares.find((entry) => entry.name === "oauth")?.config, [
    { name: "token", type: { kind: "primitive", name: "secret" }, optional: false, nullable: false, credential: true },
  ]);
});

test("rejects skipping middleware that is not SDK-wide, or skipping one that auth names", () => {
  const apiKey = middleware("apiKey", { auth: true }, async (req, next) => next(req));
  const local = middleware("local", {}, async (req, next) => next(req));
  const make = (spec: Parameters<typeof get>[1]) => sdk("A", { servers: { prod: "https://a.example.com" }, use: [apiKey], operations: { ping: get("/ping", spec) } });

  assert.throws(() => extract(make({ skip: [local] })), /skip names local, which is not SDK-wide middleware/);
  assert.throws(() => extract(make({ skip: [apiKey], auth: [[apiKey]] })), /apiKey is both skipped and named in auth/);
});

test("a logic-only package needs no operations' servers: it gets the unreachable placeholder", async () => {
  const { LOGIC_ONLY_SERVER } = await import("../src/index.ts");
  const fee = logic("fee", { input: { cents: t.int() }, returns: t.int() }, (input) => input.cents + 1);
  const Price = model("Price", { cents: t.int() }, { doc: "A price." });
  const { ir } = extract(sdk("Fees", { operations: {}, types: [Price], logic: [fee] }));
  assert.deepEqual(ir.servers, [{ name: "none", url: "https://logic-only.invalid" }]);
  assert.equal(ir.defaultServer, LOGIC_ONLY_SERVER.name);
  assert.deepEqual(ir.types.map((type) => [type.name, type.doc]), [["Price", "A price."]]);
  assert.deepEqual(ir.operations, []);
});

test("types lists models no operation uses; anything else is refused, and servers stay required with operations", () => {
  const Unused = model("Unused", { id: t.string() });
  const { ir } = extract(sdk("Api", { servers: { production: "https://example.com" }, operations: { ping: get("/ping") }, types: [Unused] }));
  assert.ok(ir.types.some((type) => type.name === "Unused"));
  assert.throws(() => extract(sdk("Bad", { operations: {}, types: [t.string()] })), /types\[0\]: only models and unions/);
  assert.throws(() => extract(sdk("NoServer", { operations: { ping: get("/ping") } })), /servers: must list at least one server/);
});
