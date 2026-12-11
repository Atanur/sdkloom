import { test } from "node:test";
import assert from "node:assert/strict";
import { apiSurface } from "../src/api-surface.ts";
import { validateIr } from "../src/validate-ir.ts";
import { validIr, type Loose } from "./fixtures.ts";

const STRING = { kind: "primitive", name: "string" };

function issuesAfter(change: (ir: Loose) => void): string[] {
  const ir = validIr();
  change(ir);
  return validateIr(ir);
}

test("a valid IR has no issues", () => {
  assert.deepEqual(validateIr(validIr()), []);
});

test("rejects values that are not an IR object", () => {
  assert.deepEqual(validateIr(null), ["$: must be an object"]);
  assert.deepEqual(validateIr([]), ["$: must be an object"]);
});

test("requires irVersion 0 and an identifier name", () => {
  assert.deepEqual(
    issuesAfter((ir) => {
      ir.irVersion = 1;
      ir.name = "my sdk";
    }),
    ["irVersion: must be 0", "name: must be an identifier"],
  );
});

test("requires at least one server", () => {
  assert.deepEqual(
    issuesAfter((ir) => {
      ir.servers = [];
    }),
    ["defaultServer: unknown server production", "servers: must list at least one server"],
  );
});

test("requires valid server URLs and unique server names", () => {
  assert.deepEqual(
    issuesAfter((ir) => {
      ir.servers = [
        { name: "production", url: "ftp://x" },
        { name: "production", url: "https://x" },
      ];
    }),
    ["servers[0].url: must be an http or https URL", "servers[1].name: duplicate server production"],
  );
});

test("reports an unknown default server", () => {
  assert.deepEqual(
    issuesAfter((ir) => {
      ir.defaultServer = "staging";
    }),
    ["defaultServer: unknown server staging"],
  );
});

test("reports duplicate type names and field names", () => {
  assert.deepEqual(
    issuesAfter((ir) => {
      ir.types.push(validIr().types[1]);
      ir.types[1].type.fields.push(field("last4"));
    }),
    ["types[1].type.fields[1].name: duplicate field last4", "types[4].name: duplicate type Card"],
  );
});

function field(name: string): Loose {
  return { name, type: STRING, optional: false, nullable: false };
}

test("reports a reference to an unknown type", () => {
  assert.deepEqual(
    issuesAfter((ir) => {
      ir.operations[0].returns = { kind: "ref", name: "Missing" };
    }),
    ["operations[0].returns: unknown type Missing"],
  );
});

test("reports an unknown type kind or primitive", () => {
  assert.deepEqual(
    issuesAfter((ir) => {
      ir.types[1].type.fields[0].type = { kind: "primitive", name: "char" };
      ir.types[2].type.fields[0].type = { kind: "tuple" };
    }),
    ["types[1].type.fields[0].type: unknown primitive char", "types[2].type.fields[0].type: unknown kind tuple"],
  );
});

test("requires enums to list at least one value", () => {
  assert.deepEqual(
    issuesAfter((ir) => {
      ir.types[0].type.fields[2].type = { kind: "enum", values: [] };
    }),
    ["types[0].type.fields[2].type.values: must list at least one value"],
  );
});

test("requires enum values to be unique", () => {
  assert.deepEqual(
    issuesAfter((ir) => {
      ir.types[0].type.fields[2].type = { kind: "enum", values: ["TRY", "TRY"] };
    }),
    ["types[0].type.fields[2].type.values[1]: duplicate value TRY"],
  );
});

test("requires union variants to name object types with unique tags", () => {
  assert.deepEqual(
    issuesAfter((ir) => {
      ir.types[3].type.variants = [
        { tag: "card", type: "Card" },
        { tag: "card", type: "PaymentMethod" },
      ];
    }),
    ["types[3].type.variants[1].tag: duplicate tag card", "types[3].type.variants[1].type: PaymentMethod is not an object type"],
  );
});

test("requires a union discriminator", () => {
  assert.deepEqual(
    issuesAfter((ir) => {
      ir.types[3].type.discriminator = "";
    }),
    ["types[3].type.discriminator: must be a non-empty string"],
  );
});

test("allows stream only as an operation body or result", () => {
  assert.deepEqual(
    issuesAfter((ir) => {
      ir.types[1].type.fields[0].type = { kind: "primitive", name: "stream" };
      ir.operations[0].params[0].type = { kind: "primitive", name: "stream" };
    }),
    [
      "operations[0].params[0].type: stream is only allowed as an operation body or result",
      "types[1].type.fields[0].type: stream is only allowed as an operation body or result",
    ],
  );
});

test("requires optional and nullable to be booleans on fields", () => {
  assert.deepEqual(
    issuesAfter((ir) => {
      ir.types[1].type.fields[0].optional = "no";
      delete ir.types[2].type.fields[0].nullable;
    }),
    ["types[1].type.fields[0].optional: must be a boolean", "types[2].type.fields[0].nullable: must be a boolean"],
  );
});

test("reports duplicate operations, bad methods and bad stability", () => {
  assert.deepEqual(
    issuesAfter((ir) => {
      ir.operations[1].name = "getOrder";
      ir.operations[1].method = "FETCH";
      ir.operations[1].stability = "alpha";
    }),
    [
      "operations[1].method: must be one of GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS",
      "operations[1].name: duplicate operation getOrder",
      "operations[1].stability: must be one of stable, beta, experimental",
    ],
  );
});

test("matches path placeholders with path parameters", () => {
  assert.deepEqual(
    issuesAfter((ir) => {
      ir.operations[0].path = "/orders/{orderId}";
    }),
    ["operations[0].params[0]: path parameter id does not appear in the path", "operations[0].path: {orderId} has no path parameter"],
  );
});

test("a path placeholder names a path parameter by its wire name", () => {
  const route = (path: string, param: Loose = {}): string[] =>
    issuesAfter((ir) => {
      ir.operations[0].path = path;
      ir.operations[0].params[0] = { name: "id", in: "path", type: STRING, optional: false, ...param };
    });

  assert.deepEqual(route("/orders/{order_id}", { name: "orderId", wire: "order_id" }), []);
  assert.deepEqual(route("/orders/{orderId}", { name: "orderId", wire: "order_id" }), ["operations[0].params[0]: path parameter orderId does not appear in the path (as {order_id})", "operations[0].path: {orderId} has no path parameter"]);
  assert.deepEqual(route("/orders/{+file_key}", { name: "fileKey", wire: "file_key", type: { kind: "primitive", name: "int" } }), ["operations[0].params[0]: {+file_key} spans path segments, so fileKey must be a string"]);
  assert.deepEqual(route("/orders/{id}", { wire: "" }), ["operations[0].params[0].wire: must be a non-empty string"]);
  assert.deepEqual(route("/orders/{a}", { name: "id", wire: "{a}" }).slice(0, 1), ["operations[0].params[0].wire: cannot contain braces or start with +"]);
});

test("parameters of a location are sent under unique names, a header's case aside", () => {
  const params = (list: Loose[]): string[] =>
    issuesAfter((ir) => {
      ir.operations[0].params.push(...list);
    });
  const query = (name: string, wire?: string): Loose => ({ name, in: "query", type: STRING, optional: true, ...(wire === undefined ? {} : { wire }) });
  const header = (name: string, wire?: string): Loose => ({ name, in: "header", type: STRING, optional: true, ...(wire === undefined ? {} : { wire }) });

  assert.deepEqual(params([query("perPage", "per_page"), query("limit")]), []);
  assert.deepEqual(params([query("a", "b"), query("b", "a")]), []);
  assert.deepEqual(params([query("perPage", "limit"), query("limit")]), ["operations[0].params[2].name: query parameter name limit is already used by perPage"]);
  assert.deepEqual(params([query("limit"), query("count", "limit")]), ["operations[0].params[2].wire: query parameter name limit is already used by limit"]);
  assert.deepEqual(params([header("requestId", "X-Request-Id"), header("trace", "x-request-id")]), ["operations[0].params[2].wire: header parameter name x-request-id is already used by requestId"]);
  assert.deepEqual(params([query("limit", "limit"), header("limit", "x-limit")]), []);
  assert.deepEqual(params([query("page", "")]), ["operations[0].params[1].wire: must be a non-empty string"]);
});

test("a parameter's wire name is part of the API surface", () => {
  const surface = (wire?: string): unknown =>
    apiSurface(
      ((): Loose => {
        const ir = validIr();
        ir.operations[0].params.push({ name: "perPage", in: "query", type: STRING, optional: true, ...(wire === undefined ? {} : { wire }) });
        return ir;
      })() as never,
    );

  assert.ok(JSON.stringify(surface()) !== JSON.stringify(surface("per_page")));
  assert.match(JSON.stringify(surface("per_page")), /"wire":"per_page"/);
});

test("requires paths to start with a slash", () => {
  assert.deepEqual(
    issuesAfter((ir) => {
      ir.operations[0].path = "orders/{id}";
    }),
    ["operations[0].path: must start with /"],
  );
});

test("rejects optional path parameters and duplicate parameters", () => {
  assert.deepEqual(
    issuesAfter((ir) => {
      ir.operations[0].params[0].optional = true;
      ir.operations[0].params.push({ name: "id", in: "path", type: STRING, optional: false });
    }),
    ["operations[0].params[0].optional: path parameters cannot be optional", "operations[0].params[1].name: duplicate path parameter id"],
  );
});

test("rejects an unknown parameter location", () => {
  assert.deepEqual(
    issuesAfter((ir) => {
      ir.operations[1].params[1].in = "cookie";
    }),
    ["operations[1].params[1].in: must be one of path, query, header"],
  );
});

test("validates error responses", () => {
  assert.deepEqual(
    issuesAfter((ir) => {
      ir.operations[0].errors = [
        { status: 404, name: "NotFound" },
        { status: 404, name: "Gone" },
        { status: 200, name: "Ok" },
      ];
    }),
    ["operations[0].errors[1].status: duplicate status 404", "operations[0].errors[2].status: must be an integer from 400 to 599"],
  );
});

test("requires middleware names to be non-empty strings", () => {
  assert.deepEqual(
    issuesAfter((ir) => {
      ir.use = ["bearer", ""];
      ir.operations[0].use = [42];
    }),
    ["operations[0].use[0]: must be a non-empty string", "use[1]: must be a non-empty string"],
  );
});

test("requires used middleware to be declared", () => {
  assert.deepEqual(
    issuesAfter((ir) => {
      ir.use = ["bearer", "retry"];
      ir.operations[1].use = ["timing"];
    }),
    ["operations[1].use[0]: unknown middleware timing", "use[1]: unknown middleware retry"],
  );
});

test("validates middleware declarations and their config fields", () => {
  assert.deepEqual(
    issuesAfter((ir) => {
      ir.middlewares.push({ name: "bearer", config: [] });
      ir.middlewares.push({ name: "bad name", config: [{ name: "x", type: { kind: "primitive", name: "nope" }, optional: false, nullable: false }] });
      ir.middlewares.push("x");
    }),
    [
      "middlewares[2].name: duplicate middleware bearer",
      "middlewares[3].config[0].type: unknown primitive nope",
      "middlewares[3].name: must be an identifier",
      "middlewares[4]: must be an object",
    ],
  );
});

test("reports malformed shapes instead of throwing", () => {
  const issues = validateIr({
    irVersion: 0,
    name: "X",
    servers: ["s"],
    defaultServer: 1,
    use: "bearer",
    types: [
      "t",
      { name: "bad name", type: {} },
      { name: "E", type: { kind: "enum", values: [1] } },
      { name: "U", type: { kind: "union", discriminator: "t", variants: [1, { tag: "", type: "Nope" }] } },
      { name: "V", type: { kind: "union", discriminator: "t", variants: [] } },
      { name: "O", type: { kind: "object", fields: [1, { name: "", type: STRING, optional: false, nullable: false }] } },
      { name: "L", type: { kind: "list", item: { kind: "map", value: 5 } } },
    ],
    operations: [
      "o",
      {
        name: "op",
        method: "GET",
        path: 1,
        params: "p",
        errors: [1, { status: 500, name: "bad name", type: { kind: "ref", name: "Nope" } }],
        stability: "stable",
        use: [],
      },
      {
        name: "x",
        method: "GET",
        path: "/",
        params: [1, { name: "", in: "query", type: STRING, optional: false }],
        errors: [],
        stability: "stable",
        use: [],
        body: 3,
      },
    ],
  });

  for (const expected of [
    "servers[0]: must be an object",
    "defaultServer: unknown server 1",
    "use: must be a list",
    "types[0]: must be an object",
    "types[1].name: must be an identifier",
    "types[1].type: unknown kind undefined",
    "types[2].type.values[0]: must be a non-empty string",
    "types[3].type.variants[0]: must be an object",
    "types[3].type.variants[1].tag: must be a non-empty string",
    "types[3].type.variants[1].type: unknown type Nope",
    "types[4].type.variants: must list at least one variant",
    "types[5].type.fields[0]: must be an object",
    "types[5].type.fields[1].name: must be a non-empty string",
    "types[6].type.item.value: must be a type",
    "operations[0]: must be an object",
    "operations[1].path: must start with /",
    "operations[1].params: must be a list",
    "operations[1].errors[0]: must be an object",
    "operations[1].errors[1].name: must be an identifier",
    "operations[1].errors[1].type: unknown type Nope",
    "operations[2].params[0]: must be an object",
    "operations[2].params[1].name: must be a non-empty string",
    "operations[2].body: must be a type",
  ]) {
    assert.ok(issues.includes(expected), `missing issue: ${expected}`);
  }
});

test("apiSurface keeps everything that affects callers and drops documentation", () => {
  const surface = apiSurface(validIr() as never) as Loose;

  assert.equal(surface["doc"], undefined);
  assert.equal(surface["operations"][0]["doc"], undefined);
  assert.equal(surface["types"][0]["type"]["fields"][3]["doc"], undefined);
  assert.equal(surface["operations"][1]["deprecated"], "Use uploadDocument.");
  assert.equal(surface["operations"][0]["path"], "/orders/{id}");
});

test("requires optional texts to be strings", () => {
  assert.deepEqual(
    issuesAfter((ir) => {
      ir.doc = 1;
      ir.operations[1].deprecated = true;
    }),
    ["doc: must be a string", "operations[1].deprecated: must be a string"],
  );
});

/** An IR with a paginated listOrders: OrderPage { data: Order[], next?: string | null }, query cursor? and offset?, limit?. */
function withPages(paginate: Loose, change: (ir: Loose) => void = () => {}): string[] {
  return issuesAfter((ir) => {
    const optional = (name: string, kind: string): Loose => ({ name, in: "query", type: { kind: "primitive", name: kind }, optional: true });
    ir["types"].push({
      name: "OrderPage",
      type: {
        kind: "object",
        fields: [
          { name: "data", type: { kind: "list", item: { kind: "ref", name: "Order" } }, optional: false, nullable: false },
          { name: "next", type: STRING, optional: true, nullable: true },
          { name: "hasMore", type: { kind: "primitive", name: "bool" }, optional: false, nullable: false },
        ],
      },
    });
    ir["operations"].push({
      name: "listOrders",
      method: "GET",
      path: "/orders",
      params: [optional("cursor", "string"), optional("offset", "int"), optional("limit", "int"), optional("after", "string")],
      returns: { kind: "ref", name: "OrderPage" },
      errors: [],
      stability: "stable",
      use: [],
      paginate,
    });
    change(ir);
  });
}

test("a paginated operation returns a page with a list of items and chains through an optional query parameter", () => {
  assert.deepEqual(withPages({ kind: "cursor", items: "data", next: "next", param: "cursor" }), []);
  assert.deepEqual(withPages({ kind: "offset", items: "data", param: "offset", limit: "limit" }), []);
  assert.deepEqual(withPages({ kind: "after", items: "data", more: "hasMore", param: "after", id: "id" }), []);
  assert.deepEqual(withPages({ kind: "link", items: "data" }), []);
  assert.deepEqual(withPages({ kind: "link" }), ["operations[2].paginate: without items, a Link-header paginated operation must return a list"]);
  const at = (path: string, message: string): string => `operations[2].paginate${path}: ${message}`;
  assert.deepEqual(withPages({ kind: "cursor", items: "next", next: "data", param: "limit" }), [
    at(".items", "must name a required list field of the page"),
    at(".next", "must name a string field of the page"),
    at(".param", "must name a string query parameter"),
  ]);
  assert.deepEqual(withPages({ kind: "offset", items: "data", param: "cursor", limit: "nope" }), [
    at(".limit", "must name an int query parameter"),
    at(".param", "must name an int query parameter"),
  ]);
  assert.deepEqual(
    withPages({ kind: "cursor", items: "data", next: "next", param: "cursor" }, (ir) => {
      ir["operations"][2]["returns"] = { kind: "list", item: { kind: "ref", name: "Order" } };
    }),
    [at("", "needs an operation that returns a model (one page)")],
  );
  assert.deepEqual(
    withPages({ kind: "cursor", items: "data", next: "next", param: "cursor" }, (ir) => {
      ir["operations"][2]["params"][0]["optional"] = false;
    }),
    [at(".param", "must be optional: the first page is fetched without it")],
  );
});

test("pagination by after needs a bool more field, a string query parameter and an item model with a required string id", () => {
  const at = (path: string, message: string): string => `operations[2].paginate${path}: ${message}`;
  assert.deepEqual(withPages({ kind: "after", items: "data", more: "next", param: "offset", id: "amount" }), [
    at(".id", "must name a required string field of the item model"),
    at(".more", "must name a required bool field of the page"),
    at(".param", "must name a string query parameter"),
  ]);
  assert.deepEqual(withPages({ kind: "after", items: "data", more: "hasMore", param: "after", id: "note" }), [at(".id", "must name a required string field of the item model")]);
  assert.deepEqual(
    withPages({ kind: "after", items: "data", more: "hasMore", param: "after", id: "id" }, (ir) => {
      ir["types"][ir["types"].length - 1]["type"]["fields"][0]["type"]["item"] = STRING;
    }),
    [at(".items", "must be a list of models: the next page starts after the last item's id")],
  );
});

test("a webhook names a payload type and an HMAC-SHA256 signature whose signed text includes the body", () => {
  const signature = { kind: "hmac", algorithm: "sha256", header: "webhook-signature", encoding: "base64", prefix: "v1,", separator: " ", signed: "{webhook-id}.{webhook-timestamp}.{body}", timestamp: { header: "webhook-timestamp", toleranceSeconds: 300 }, secret: "base64", secretPrefix: "whsec_" };
  const hook = (change: Loose = {}): string[] => issuesAfter((ir) => {
    ir["webhooks"] = [{ name: "orderEvents", payload: { kind: "ref", name: "Order" }, signature: { ...signature, ...change } }];
  });

  assert.deepEqual(hook(), []);
  assert.deepEqual(hook({ signed: "{webhook-id}", encoding: "base32", header: "X-Sig" }), [
    "webhooks[0].signature.encoding: must be one of hex, base64",
    "webhooks[0].signature.header: must be a lower-case header name",
    "webhooks[0].signature.signed: must include {body}",
  ]);
  assert.deepEqual(hook({ signed: "{Body}.{body}", timestamp: { header: "webhook-timestamp", toleranceSeconds: 0 } }), [
    "webhooks[0].signature.signed: {Body} is not {body}, {@parameter} or a lower-case header name",
    "webhooks[0].signature.timestamp.toleranceSeconds: must be a positive integer",
  ]);
});

test("a webhook signature may use SHA-1, SHA-256 or SHA-512 and no other algorithm", () => {
  const hook = (algorithm: string): string[] => issuesAfter((ir) => {
    ir["webhooks"] = [{ name: "orderEvents", payload: { kind: "ref", name: "Order" }, signature: { kind: "hmac", algorithm, header: "x-signature", encoding: "hex", signed: "{body}", secret: "text" } }];
  });

  for (const algorithm of ["sha1", "sha256", "sha512"]) assert.deepEqual(hook(algorithm), [], algorithm);
  assert.deepEqual(hook("md5"), ["webhooks[0].signature.algorithm: must be one of sha1, sha256, sha512"]);
});

test("a composite signature header names its signature parameter, takes its timestamp from a parameter and signs {@parameter}", () => {
  const stripe = { kind: "hmac", algorithm: "sha256", header: "stripe-signature", encoding: "hex", composite: { separator: ",", signatureKey: "v1" }, signed: "{@t}.{body}", timestamp: { key: "t", toleranceSeconds: 300 }, secret: "text" };
  const hook = (change: Loose = {}): string[] => issuesAfter((ir) => {
    ir["webhooks"] = [{ name: "orderEvents", payload: { kind: "ref", name: "Order" }, signature: { ...stripe, ...change } }];
  });

  assert.deepEqual(hook(), []);
  assert.deepEqual(hook({ composite: { separator: "", signatureKey: "v 1" } }), [
    'webhooks[0].signature.composite.separator: must be a non-empty string without "="',
    "webhooks[0].signature.composite.signatureKey: must be a parameter name (letters, digits, - and _)",
  ]);
  assert.deepEqual(hook({ separator: " ", prefix: "v1," }), [
    "webhooks[0].signature.prefix: does not apply to a composite signature header",
    "webhooks[0].signature.separator: does not apply to a composite signature header",
  ]);
  assert.deepEqual(hook({ timestamp: { header: "x-time", toleranceSeconds: 300 } }), [
    "webhooks[0].signature.timestamp.header: a composite signature header carries its timestamp as a parameter: use key",
    "webhooks[0].signature.timestamp.key: must be the name of a parameter of the composite header",
  ]);
  assert.deepEqual(hook({ signed: "{@t y}.{body}" }), ["webhooks[0].signature.signed: {@t y} is not {@parameter}"]);
  // Without a composite header, {@t} and a timestamp key have nothing to refer to.
  const { composite: _composite, ...plain } = stripe;
  const unrelated = issuesAfter((ir) => {
    ir["webhooks"] = [{ name: "orderEvents", payload: { kind: "ref", name: "Order" }, signature: plain }];
  });
  assert.deepEqual(unrelated, [
    "webhooks[0].signature.signed: {@t} needs a composite signature header",
    "webhooks[0].signature.timestamp.header: must be a lower-case header name",
    "webhooks[0].signature.timestamp.key: only applies to a composite signature header",
  ]);
});

test("an event stream operation names the type of its events' data and neither returns a result nor paginates", () => {
  const stream = (change: (operation: Loose) => void = () => {}): string[] =>
    issuesAfter((ir) => {
      const operation: Loose = { name: "watchOrders", method: "GET", path: "/orders/events", params: [], events: { kind: "ref", name: "Order" }, errors: [], stability: "stable", use: [] };
      change(operation);
      ir["operations"].push(operation);
    });

  assert.deepEqual(stream(), []);
  assert.deepEqual(stream((operation) => (operation["events"] = { kind: "primitive", name: "string" })), []);
  assert.deepEqual(
    stream((operation) => {
      operation["returns"] = { kind: "ref", name: "Order" };
      operation["events"] = { kind: "ref", name: "Missing" };
    }),
    ["operations[2].events: an operation returns either a result or events, not both", "operations[2].events: unknown type Missing"],
  );
});

test("a {+name} placeholder names a string path parameter", () => {
  const route = (type: Loose): string[] =>
    issuesAfter((ir) => {
      ir["operations"].push({ name: "getFile", method: "GET", path: "/files/{+key}", params: [{ name: "key", in: "path", type, optional: false }], errors: [], stability: "stable", use: [] });
    });

  assert.deepEqual(route({ kind: "primitive", name: "string" }), []);
  assert.deepEqual(route({ kind: "primitive", name: "int" }), ["operations[2].params[0]: {+key} spans path segments, so key must be a string"]);
});

test("a long-running operation polls an operation that returns the same model, by an id field, until a status is done", () => {
  const wait = { poll: "getExport", param: "id", from: "id", field: "status", done: ["done", "failed"], intervalMs: 1000, timeoutMs: 60000 };
  const lro = (change: Loose = {}, pollParams: Loose[] = [{ name: "id", in: "path", type: STRING, optional: false }]): string[] =>
    issuesAfter((ir) => {
      ir["types"].push({ name: "Export", type: { kind: "object", fields: [{ name: "id", type: STRING, optional: false, nullable: false }, { name: "status", type: { kind: "enum", values: ["running", "done", "failed"] }, optional: false, nullable: false }] } });
      ir["operations"].push({ name: "startExport", method: "POST", path: "/exports", params: [], returns: { kind: "ref", name: "Export" }, errors: [], stability: "stable", use: [], wait: { ...wait, ...change } });
      ir["operations"].push({ name: "getExport", method: "GET", path: "/exports/{id}", params: pollParams, returns: { kind: "ref", name: "Export" }, errors: [], stability: "stable", use: [] });
    });

  assert.deepEqual(lro(), []);
  assert.deepEqual(lro({ poll: "nope" }), ["operations[2].wait.poll: must name an operation"]);
  assert.deepEqual(lro({ from: "missing", field: "missing", done: [], intervalMs: 0 }), [
    "operations[2].wait.done: must list the field values that mean the work is finished",
    "operations[2].wait.field: must name a required string or enum field of the result",
    "operations[2].wait.from: must name a required string or int field of the result",
    "operations[2].wait.intervalMs: must be a positive integer",
  ]);
  assert.deepEqual(lro({}, [{ name: "id", in: "query", type: STRING, optional: false }]), ["operations[2].wait.param: must be a required path parameter of getExport", "operations[3].path: {id} has no path parameter"]);
});

/** startRun(owner, repo) returns Run { id: int, status }; getRun(owner, repo, runId: int) polls it. */
function pollIr(change: { readonly wait?: Loose; readonly poll?: Loose[]; readonly start?: Loose[]; readonly runId?: Loose } = {}): string[] {
  const text = { kind: "primitive", name: "string" };
  const int = { kind: "primitive", name: "int" };
  const path = (name: string, type: Loose = text): Loose => ({ name, in: "path", type, optional: false });
  return issuesAfter((ir) => {
    ir["types"].push({ name: "Run", type: { kind: "object", fields: [{ name: "id", type: int, optional: false, nullable: false }, { name: "status", type: text, optional: false, nullable: false }] } });
    const wait = { poll: "getRun", param: "runId", from: "id", field: "status", done: ["completed"], intervalMs: 1000, timeoutMs: 60000, ...change.wait };
    ir["operations"].push({ name: "startRun", method: "POST", path: "/repos/{owner}/{repo}/runs", params: change.start ?? [path("owner"), path("repo")], returns: { kind: "ref", name: "Run" }, errors: [], stability: "stable", use: [], wait });
    ir["operations"].push({ name: "getRun", method: "GET", path: "/repos/{owner}/{repo}/runs/{runId}", params: change.poll ?? [path("owner"), path("repo"), path("runId", change.runId?.["type"] ?? int)], returns: { kind: "ref", name: "Run" }, errors: [], stability: "stable", use: [] });
  });
}

test("a long-running operation can poll with several path parameters and a numeric id", () => {
  assert.deepEqual(pollIr(), []);
  const text = { kind: "primitive", name: "string" };
  assert.deepEqual(pollIr({ runId: { type: text } }), ["operations[2].wait.param: has a different type than field id of the result"]);
  assert.deepEqual(pollIr({ start: [{ name: "owner", in: "path", type: text, optional: false }] }).length, 2);
  assert.deepEqual(pollIr({ start: [{ name: "owner", in: "path", type: text, optional: false }] })[0], "operations[2].path: {repo} has no path parameter");
  assert.deepEqual(
    pollIr({ start: [{ name: "owner", in: "path", type: text, optional: false }, { name: "repo", in: "path", type: { kind: "primitive", name: "int" }, optional: false }] }),
    ["operations[2].wait.param: getRun also needs required parameter repo, which the operation must have too, with the same location and type"],
  );
  assert.deepEqual(pollIr({ wait: { param: "owner" } }), ["operations[2].wait.param: getRun also needs required parameter runId, which the operation must have too, with the same location and type", "operations[2].wait.param: has a different type than field id of the result"]);
});

/** An IR with createSearch(body: SearchRequest { query, variables: Variables { first, after? } }) paginated through a body cursor. */
function bodyCursor(param: string, change: (ir: Loose) => void = () => {}): string[] {
  return withPages({ kind: "cursor", items: "data", next: "next", param, in: "body" }, (ir) => {
    const text = (name: string, optional = false): Loose => ({ name, type: STRING, optional, nullable: false });
    ir["types"].push({ name: "Variables", type: { kind: "object", fields: [text("first"), text("after", true)] } });
    ir["types"].push({ name: "SearchRequest", type: { kind: "object", fields: [text("query"), { name: "variables", type: { kind: "ref", name: "Variables" }, optional: false, nullable: false }] } });
    ir["operations"][2]["method"] = "POST";
    ir["operations"][2]["params"] = [];
    ir["operations"][2]["body"] = { kind: "ref", name: "SearchRequest" };
    change(ir);
  });
}

test("a cursor can live in an optional string field of a required model inside the request body", () => {
  const at = (message: string): string => `operations[2].paginate.param: ${message}`;
  assert.deepEqual(bodyCursor("variables.after"), []);
  assert.deepEqual(bodyCursor("variables.first"), [at("must name an optional string field of the request body")]);
  assert.deepEqual(bodyCursor("variables.nope"), [at("variables.nope is not a field of the request body")]);
  assert.deepEqual(bodyCursor("query.after"), [at("query must be a required model field, to hold the cursor")]);
  assert.deepEqual(bodyCursor(""), [at("must be the dotted path of a body field")]);
  assert.deepEqual(
    bodyCursor("variables.after", (ir) => {
      ir["types"][ir["types"].length - 1]["type"]["fields"][1]["optional"] = true;
    }),
    [at("variables must be a required model field, to hold the cursor")],
  );
  assert.deepEqual(
    bodyCursor("variables.after", (ir) => {
      delete ir["operations"][2]["body"];
    }),
    ["operations[2].paginate: a cursor in the body needs an operation whose body is a model"],
  );
});

test("multipart is only allowed as an operation body", () => {
  const multipart = { kind: "primitive", name: "multipart" };
  assert.deepEqual(issuesAfter((ir) => ir["operations"].push({ name: "upload", method: "POST", path: "/files", params: [], body: multipart, errors: [], stability: "stable", use: [] })), []);
  assert.deepEqual(issuesAfter((ir) => ir["operations"].push({ name: "download", method: "GET", path: "/files", params: [], returns: multipart, errors: [], stability: "stable", use: [] })), ["operations[2].returns: multipart is only allowed as an operation body"]);
});

test("API versions are a lower-case header and distinct values, and an operation's since is one of them", () => {
  const versions = (apiVersions: Loose | undefined, since?: unknown): string[] =>
    issuesAfter((ir) => {
      if (apiVersions !== undefined) ir["apiVersions"] = apiVersions;
      if (since !== undefined) ir["operations"][0]["since"] = since;
    });

  assert.deepEqual(versions({ header: "api-version", values: ["2024-06-20", "2025-01-01"] }, "2025-01-01"), []);
  assert.deepEqual(versions({ header: "Api-Version", values: ["a", "a"] }, "b"), [
    "apiVersions.header: must be a lower-case header name",
    "apiVersions.values: a is listed twice",
    "operations[0].since: must be one of apiVersions.values",
  ]);
  assert.deepEqual(versions(undefined, "a"), ["operations[0].since: needs apiVersions"]);
});

test("logic functions have identifiers, required int, number, string or bool inputs and such a result", () => {
  const int = { kind: "primitive", name: "int" };
  const field = (name: string, type: Loose, optional = false): Loose => ({ name, type, optional, nullable: false });
  assert.deepEqual(issuesAfter((ir) => (ir["logic"] = [{ name: "feeCents", input: [field("amount", int), field("country", STRING)], returns: int, doc: "A fee." }])), []);
  assert.deepEqual(
    issuesAfter((ir) => {
      ir["logic"] = [
        { name: "fee-cents", input: [field("amount", int, true), field("when", { kind: "primitive", name: "datetime" })], returns: { kind: "list", items: int } },
        { name: "same", input: [], returns: int },
        { name: "same", input: [], returns: int },
        "nope",
      ];
    }),
    [
      "logic[0].input[0]: a logic input is a required int, number, string or bool",
      "logic[0].input[1]: a logic input is a required int, number, string or bool",
      "logic[0].name: must be an identifier",
      "logic[0].returns: a logic function returns an int, number, string or bool",
      "logic[2].name: duplicate logic function same",
      "logic[3]: must be an object",
    ],
  );
  assert.deepEqual(issuesAfter((ir) => (ir["logic"] = "nope")), ["logic: must be a list"]);
});

test("logic names may not clash with types, middleware, operations or names the SDKs use, however they are spelled", () => {
  const int = { kind: "primitive", name: "int" };
  const issues = issuesAfter((ir) => {
    const typeName = String(ir["types"][0]["name"]);
    ir["logic"] = [
      { name: typeName.charAt(0).toLowerCase() + typeName.slice(1), input: [], returns: int },
      { name: "new_client", input: [], returns: int },
      { name: "feeCents", input: [], returns: int },
    ];
  });
  assert.equal(issues.length, 2, issues.join("\n"));
  assert.match(issues[0] ?? "", /^logic\[0\]\.name: \w+ would clash with type \w+ in some languages; rename the logic function$/);
  assert.equal(issues[1], "logic[1].name: new_client would clash with a name the generated SDKs use in some languages; rename the logic function");
});

test("a model's fields have unique JSON names, and only model fields have a wire name", () => {
  const withFields = (fields: Loose[]): string[] =>
    issuesAfter((ir) => {
      ir["types"].push({ name: "Mail", type: { kind: "object", fields } });
    });
  const field = (name: string, extra: Loose = {}): Loose => ({ name, type: STRING, optional: false, nullable: false, ...extra });

  assert.deepEqual(withFields([field("replyTo", { wire: "reply_to" }), field("to")]), []);
  assert.deepEqual(withFields([field("replyTo", { wire: "to" }), field("to")]), ["types[4].type.fields[1].name: JSON name to is already used by field replyTo"]);
  assert.deepEqual(withFields([field("a", { wire: "b" }), field("b", { wire: "a" })]), []);
  assert.deepEqual(withFields([field("a", { wire: "" })]), ["types[4].type.fields[0].wire: must be a non-empty string"]);
  assert.deepEqual(
    issuesAfter((ir) => {
      ir["middlewares"][0]["config"][0]["wire"] = "api_key";
    }),
    ["middlewares[0].config[0].wire: only model fields have a wire name"],
  );
});

test("a oneOf has two or more variants of different JSON kinds and is only the type of a model field", () => {
  const withOneOf = (variants: Loose[], use: "field" | "list" | "body" = "field"): string[] =>
    issuesAfter((ir) => {
      ir["types"].push({ name: "Either", type: { kind: "oneOf", variants } });
      const ref = { kind: "ref", name: "Either" };
      if (use === "body") ir["operations"][0]["returns"] = ref;
      else ir["types"].push({ name: "Holder", type: { kind: "object", fields: [{ name: "value", type: use === "list" ? { kind: "list", item: ref } : ref, optional: false, nullable: false }] } });
    });
  const LIST = { kind: "list", item: STRING };

  assert.deepEqual(withOneOf([STRING, LIST]), []);
  assert.deepEqual(withOneOf([STRING, LIST], "list"), []);
  assert.deepEqual(withOneOf([STRING, LIST], "body"), []);
  assert.deepEqual(withOneOf([STRING]), ["types[4].type.variants: must list at least two variants"]);
  assert.deepEqual(withOneOf([STRING, { kind: "enum", values: ["a"] }]), ["types[4].type.variants[1]: variants 0 and 1 are both a JSON string, so a value could not be told apart"]);
  assert.deepEqual(withOneOf([STRING, { kind: "primitive", name: "decimal" }]), ["types[4].type.variants[1]: decimal cannot be a oneOf variant: it has no single JSON kind"]);
  assert.deepEqual(withOneOf([STRING, { kind: "ref", name: "Card" }, { kind: "map", value: STRING }]), [
    "types[4].type.variants[2]: several object variants must all be models or unions, told apart by their required fields; a map would match any object",
  ]);
  assert.deepEqual(withOneOf([STRING, { kind: "ref", name: "Nope" }]), ["types[4].type.variants[1]: unknown type Nope"]);
});

test("a oneOf may have several object variants, told apart by their required fields", () => {
  const field = (name: string, extra: Loose = {}): Loose => ({ name, type: STRING, optional: false, nullable: false, ...extra });
  const withObjects = (variants: string[], types: Loose[] = []): string[] =>
    issuesAfter((ir) => {
      ir["types"].push(...types);
      ir["types"].push({ name: "Either", type: { kind: "oneOf", variants: variants.map((name) => ({ kind: "ref", name })) } });
    });
  const user = { name: "User", type: { kind: "object", fields: [field("id"), field("email"), field("nick", { optional: true })] } };
  const team = { name: "Team", type: { kind: "object", fields: [field("id"), field("members", { wire: "member_ids" })] } };
  const loose = { name: "Loose", type: { kind: "object", fields: [field("note", { optional: true })] } };

  // Card requires last4, Bank requires iban, PaymentMethod (a union) requires its discriminator.
  assert.deepEqual(withObjects(["Card", "Bank", "PaymentMethod"]), []);
  assert.deepEqual(withObjects(["User", "Team"], [user, team]), []);
  // A variant requiring nothing reads every object, so it can only come last.
  assert.deepEqual(withObjects(["User", "Loose"], [user, loose]), []);
  assert.deepEqual(withObjects(["Loose", "User"], [user, loose]), [
    "types[6].type.variants[1]: variant 0 matches every object variant 1 matches (it requires no fields), so variant 1 would never be read; put the variant with more required fields first",
  ]);
  // The same required fields: the second could never be read.
  assert.deepEqual(withObjects(["Card", "Card"]), [
    "types[4].type.variants[1]: variant 0 matches every object variant 1 matches (it requires last4), so variant 1 would never be read; put the variant with more required fields first",
  ]);
});

test("date, uuid and unknown are primitives; unknown and bytes are not parameters or oneOf variants", () => {
  const prim = (name: string): Loose => ({ kind: "primitive", name });
  const field = (name: string, type: Loose): Loose => ({ name, type, optional: false, nullable: false });
  assert.deepEqual(
    issuesAfter((ir) =>
      ir["types"].push({
        name: "Event",
        type: { kind: "object", fields: [field("on", prim("date")), field("id", prim("uuid")), field("at", prim("datetime")), field("data", prim("unknown")), field("blob", prim("bytes")), field("blobs", { kind: "list", item: prim("bytes") })] },
      }),
    ),
    [],
  );
  assert.deepEqual(issuesAfter((ir) => ir["operations"][0]["params"].push({ name: "since", in: "query", type: prim("date"), optional: true }, { name: "trace", in: "header", type: prim("uuid"), optional: true })), []);
  assert.deepEqual(issuesAfter((ir) => ir["operations"][0]["params"].push({ name: "filter", in: "query", type: prim("unknown"), optional: true })), ["operations[0].params[1].type: a parameter cannot be unknown"]);
  assert.deepEqual(issuesAfter((ir) => ir["types"].push({ name: "Either", type: { kind: "oneOf", variants: [prim("uuid"), { kind: "list", item: STRING }] } })), []);
  assert.deepEqual(issuesAfter((ir) => ir["types"].push({ name: "Either", type: { kind: "oneOf", variants: [STRING, prim("unknown")] } })), [
    "types[4].type.variants[1]: unknown cannot be a oneOf variant: it has no single JSON kind",
  ]);
  assert.deepEqual(issuesAfter((ir) => ir["types"].push({ name: "Either", type: { kind: "oneOf", variants: [prim("uuid"), prim("date")] } })), [
    "types[4].type.variants[1]: variants 0 and 1 are both a JSON string, so a value could not be told apart",
  ]);
  assert.deepEqual(issuesAfter((ir) => (ir["operations"][0]["returns"] = prim("unknown"))), []);
});

test("a type may refer to itself when a field on the cycle is optional, nullable, a list or a map", () => {
  const field = (name: string, type: Loose, extra: Loose = {}): Loose => ({ name, type, optional: false, nullable: false, ...extra });
  const node = (fields: Loose[]): string[] => issuesAfter((ir) => ir["types"].push({ name: "Node", type: { kind: "object", fields: [field("value", STRING), ...fields] } }));
  const self = { kind: "ref", name: "Node" };

  assert.deepEqual(node([field("children", { kind: "list", item: self })]), []);
  assert.deepEqual(node([field("byName", { kind: "map", value: self })]), []);
  assert.deepEqual(node([field("next", self, { optional: true })]), []);
  assert.deepEqual(node([field("parent", self, { nullable: true })]), []);
  assert.deepEqual(node([field("next", self)]), [
    "types[4]: Node refers to itself through required fields only, so no finite value has this type; make one of them optional, nullable or a list",
  ]);
  // Mutual recursion: A needs B and B needs A, with no way out.
  assert.deepEqual(
    issuesAfter((ir) => {
      ir["types"].push({ name: "A", type: { kind: "object", fields: [field("b", { kind: "ref", name: "B" })] } });
      ir["types"].push({ name: "B", type: { kind: "object", fields: [field("a", { kind: "ref", name: "A" })] } });
    }),
    [
      "types[4]: A refers to itself through required fields only, so no finite value has this type; make one of them optional, nullable or a list",
      "types[5]: B refers to itself through required fields only, so no finite value has this type; make one of them optional, nullable or a list",
    ],
  );
  // A union or oneOf on the cycle with another variant is a way out: an expression tree.
  assert.deepEqual(
    issuesAfter((ir) => {
      ir["types"].push({ name: "Literal", type: { kind: "object", fields: [field("value", STRING)] } });
      ir["types"].push({ name: "Sum", type: { kind: "object", fields: [field("left", { kind: "ref", name: "Expr" }), field("right", { kind: "ref", name: "Expr" })] } });
      ir["types"].push({ name: "Expr", type: { kind: "union", discriminator: "op", variants: [{ tag: "lit", type: "Literal" }, { tag: "sum", type: "Sum" }] } });
    }),
    [],
  );
});

test("int64 is a primitive; it is not a oneOf variant and not a logic input or result", () => {
  const int64 = { kind: "primitive", name: "int64" };
  const field = (name: string, type: Loose): Loose => ({ name, type, optional: false, nullable: false });

  assert.deepEqual(issuesAfter((ir) => ir["types"].push({ name: "Counter", type: { kind: "object", fields: [field("id", int64)] } })), []);
  assert.deepEqual(issuesAfter((ir) => (ir["operations"][0]["params"].push({ name: "n", in: "query", type: int64, optional: true }))), []);
  assert.deepEqual(
    issuesAfter((ir) => {
      ir["types"].push({ name: "Either", type: { kind: "oneOf", variants: [STRING, int64] } });
      ir["types"].push({ name: "Holder", type: { kind: "object", fields: [field("value", { kind: "ref", name: "Either" })] } });
    }),
    ["types[4].type.variants[1]: int64 cannot be a oneOf variant: it has no single JSON kind"],
  );
  assert.deepEqual(issuesAfter((ir) => (ir["logic"] = [{ name: "next", input: [field("id", int64)], returns: int64 }])), [
    "logic[0].input[0]: a logic input is a required int, number, string or bool",
    "logic[0].returns: a logic function returns an int, number, string or bool",
  ]);
});

test("returnsNullable is a boolean on an operation with a JSON result, and not with pagination or waiting", () => {
  const nullable = (change: Loose = {}, flag: unknown = true): string[] =>
    issuesAfter((ir) => {
      ir["operations"].push({ name: "findOrder", method: "GET", path: "/orders/find", params: [], returns: { kind: "ref", name: "Order" }, returnsNullable: flag, errors: [], stability: "stable", use: [], ...change });
    });

  assert.deepEqual(nullable(), []);
  assert.deepEqual(nullable({}, false), []);
  assert.deepEqual(nullable({}, "yes"), ["operations[2].returnsNullable: must be a boolean"]);
  assert.deepEqual(nullable({ returns: { kind: "primitive", name: "bytes" } }), ["operations[2].returnsNullable: a stream, bytes or multipart result cannot be null"]);
  assert.deepEqual(nullable({ paginate: { kind: "link", items: undefined } }).includes("operations[2].returnsNullable: a paginated operation cannot return null"), true);
  assert.deepEqual(nullable({ wait: { poll: "getOrder", param: "id", from: "id", field: "status", done: ["done"], intervalMs: 1, timeoutMs: 2 } }).includes("operations[2].returnsNullable: an operation that is waited for cannot return null"), true);
});

test("an operation without a result cannot be nullable, and a poll target cannot return null", () => {
  const without = issuesAfter((ir) => {
    ir["operations"].push({ name: "ping", method: "GET", path: "/ping", params: [], returnsNullable: true, errors: [], stability: "stable", use: [] });
  });
  assert.deepEqual(without, ["operations[2].returnsNullable: needs a result (returns)"]);
});

test("an operation's skip names SDK-wide middleware once each", () => {
  assert.deepEqual(
    issuesAfter((ir) => {
      ir.operations[0].skip = ["bearer"];
    }),
    [],
  );
  assert.deepEqual(
    issuesAfter((ir) => {
      ir.operations[0].skip = ["hmacSign", "bearer", "bearer"];
    }),
    ["operations[0].skip[0]: hmacSign is not SDK-wide middleware (Ir.use)", "operations[0].skip[2]: duplicate bearer"],
  );
});

test("an operation's auth alternatives run for it, and authentication middleware it does not name is skipped", () => {
  const withAuthFlag = (ir: Loose): void => {
    ir.middlewares[0].auth = true;
  };
  assert.deepEqual(
    issuesAfter((ir) => {
      withAuthFlag(ir);
      ir.operations[0].auth = [];
      ir.operations[0].skip = ["bearer"];
    }),
    [],
  );
  assert.deepEqual(
    issuesAfter((ir) => {
      withAuthFlag(ir);
      ir.operations[0].auth = [];
    }),
    ["operations[0].skip: authentication middleware bearer is not in auth and must be skipped"],
  );
  assert.deepEqual(
    issuesAfter((ir) => {
      withAuthFlag(ir);
      ir.operations[0].auth = [["bearer"], ["hmacSign"], ["nope"]];
    }),
    ["operations[0].auth[1][0]: hmacSign does not run for this operation (add it to use)", "operations[0].auth[2][0]: unknown middleware nope"],
  );
  assert.deepEqual(
    issuesAfter((ir) => {
      ir.middlewares[0].auth = "yes";
      ir.operations[0].auth = "bearer";
    }),
    ["middlewares[0].auth: must be true when present", "operations[0].auth: must be a list of alternatives"],
  );
});

test("credential is only allowed, as true, on a secret middleware config field", () => {
  assert.deepEqual(
    issuesAfter((ir) => {
      ir.middlewares[0].config[0].credential = true;
    }),
    [],
  );
  assert.deepEqual(
    issuesAfter((ir) => {
      ir.middlewares[0].config[0].type = STRING;
      ir.middlewares[0].config[0].credential = true;
    }),
    ["middlewares[0].config[0].credential: is only allowed on a secret field"],
  );
});
