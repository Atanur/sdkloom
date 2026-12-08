// The API the shared conformance cases are written against. It is small on purpose: every operation exists to
// exercise one SDK behaviour (optional and nullable values, wire names, path and query encoding, the four ways of
// paging, declared and undeclared error statuses, middleware) the same way in every language.

import { get, head, middleware, model, options, page, part, patch, poll, post, put, sdk, t } from "@sdkloom/core";

const Item = model("Item", {
  id: t.string(),
  name: t.string(),
  status: t.enum(["open", "closed"]),
  // Optional: may be absent. Nullable: may be null. Both: may be absent or null. Neither: always present.
  note: t.optional(t.string()),
  deletedAt: t.nullable(t.string()),
  nickname: t.optional(t.nullable(t.string())),
  tags: t.optional(t.list(t.string())),
});

const NewItem = model("NewItem", {
  name: t.string(),
  note: t.optional(t.string()),
  nickname: t.optional(t.nullable(t.string())),
  tags: t.optional(t.list(t.string())),
});

const Address = model("Address", { street: t.string(), postalCode: t.string({ wire: "postal_code" }) });

// Callers write displayName, homePage, previousNames and mailingAddress; the API sends display_name, home_page,
// previous_names and mailing_address. displayName is required, so an SDK that ignored the alias would fail to read it.
const profileFields = {
  displayName: t.string({ wire: "display_name" }),
  homePage: t.optional(t.string({ wire: "home_page" })),
  previousNames: t.optional(t.list(t.string(), { wire: "previous_names" })),
  mailingAddress: t.optional(t.wire("mailing_address", Address)),
};

const Profile = model("Profile", { id: t.string(), ...profileFields });
const NewProfile = model("NewProfile", profileFields);

const StoredFile = model("StoredFile", { key: t.string(), size: t.int() });

// 64-bit integers: JavaScript numbers hold integers exactly only up to 2^53, so the TypeScript SDK reads t.int64() as a
// bigint and every other SDK as its own 64-bit integer. 9007199254740993 (2^53 + 1) and 9223372036854775807 (2^63 - 1)
// must come back with every digit.
const Ledger = model("Ledger", { id: t.int64(), balance: t.int64(), floor: t.int64(), owner: t.string() });

const ItemPage = model("ItemPage", {
  items: t.list(Item),
  nextCursor: t.optional(t.nullable(t.string())),
});

const Event = model("Event", { id: t.string(), type: t.string() });
const EventPage = model("EventPage", { events: t.list(Event) });

const Member = model("Member", { id: t.string(), name: t.string() });
const MemberPage = model("MemberPage", {
  data: t.list(Member),
  hasMore: t.bool({ wire: "has_more" }),
});

// A GraphQL-style request: the cursor lives in variables.after, inside the JSON body.
const SearchVariables = model("SearchVariables", { first: t.int(), after: t.optional(t.string()) });
const SearchRequest = model("SearchRequest", { query: t.string(), variables: SearchVariables });

// A job addressed by an int id under two path parameters, like a GitHub Actions workflow run.
const Job = model("Job", { id: t.int(), status: t.enum(["queued", "in_progress", "completed"]) });

// An OAuth2 token request: sent as application/x-www-form-urlencoded, fields sorted by their wire names.
const TokenRequest = model("TokenRequest", {
  grantType: t.string({ wire: "grant_type" }),
  clientId: t.string({ wire: "client_id" }),
  scope: t.optional(t.list(t.string())),
  note: t.optional(t.string()),
  expiresIn: t.optional(t.int({ wire: "expires_in" })),
  offline: t.optional(t.bool()),
});
const Token = model("Token", { accessToken: t.string({ wire: "access_token" }), tokenType: t.string({ wire: "token_type" }) });

const Problem = model("Problem", { code: t.string(), message: t.string() });

// Runs first (SDK-wide), then any operation middleware. Leaves a trail in x-stamp and reads a setting.
const stamp = middleware(
  "stamp",
  { doc: "Sets x-stamp to the operation name, and x-tenant when the client has a tenant.", config: { tenant: t.optional(t.string({ doc: "Sent as x-tenant." })) } },
  async (req, next, ctx) => {
    const stamped = req.withHeader("x-stamp", "sdk:" + ctx.operation.name);
    const tenant = ctx.config.tenant;
    if (tenant === undefined) {
      return next(stamped);
    }
    return next(stamped.withHeader("x-tenant", tenant));
  },
);

// Runs after `stamp`: appends to what it left in x-stamp.
const opStamp = middleware("opStamp", { doc: "Appends the operation name to x-stamp." }, async (req, next, ctx) => {
  const seen = req.header("x-stamp") ?? "";
  return next(req.withHeader("x-stamp", seen + ">op:" + ctx.operation.name));
});

const id = { id: t.string() };

export default sdk("Conformance", {
  doc: "The API the shared conformance cases run against.",
  servers: { production: "https://api.conformance.example.com/v1" },
  use: [stamp],
  operations: {
    getItem: get("/items/{id}", { path: id, returns: Item, errors: { 404: "ItemNotFound" }, doc: "Returns one item; a 404 is ItemNotFound." }),
    findItem: get("/items/find", {
      query: { q: t.string() },
      returns: t.nullable(Item),
      doc: "A nullable result: the body is an item, or JSON null when nothing matches.",
    }),
    // Every shape of a nullable result: a value type, a reference type, an enum, a list, a list of models and a map.
    findCount: get("/nullable/count", { returns: t.nullable(t.int()), doc: "A nullable int." }),
    findFlag: get("/nullable/flag", { returns: t.nullable(t.bool()), doc: "A nullable bool." }),
    findLabel: get("/nullable/label", { returns: t.nullable(t.string()), doc: "A nullable string." }),
    findState: get("/nullable/state", { returns: t.nullable(t.enum(["open", "closed"])), doc: "A nullable enum." }),
    findNames: get("/nullable/names", { returns: t.nullable(t.list(t.string())), doc: "A nullable list of strings." }),
    findItems: get("/nullable/items", { returns: t.nullable(t.list(Item)), doc: "A nullable list of models." }),
    findScores: get("/nullable/scores", { returns: t.nullable(t.map(t.int())), doc: "A nullable map." }),
    createItem: post("/items", {
      body: NewItem,
      returns: Item,
      errors: { 422: { name: "InvalidItem", type: Problem } },
      doc: "Creates an item; fields that are not set are not sent.",
    }),
    tagItem: put("/items/{id}/tag", { path: id, use: [opStamp], returns: Item, doc: "Has operation middleware that runs after the SDK-wide one." }),
    requestToken: post("/oauth/token", { form: TokenRequest, returns: Token, doc: "A form-urlencoded request body." }),
    patchItem: patch("/items/{id}", {
      path: id,
      body: NewItem,
      contentType: "application/merge-patch+json",
      returns: Item,
      doc: "A JSON body with its own media type.",
    }),
    exportItems: get("/items/export", { accept: "text/csv", returns: t.string(), doc: "A text result: Accept is text/csv and the body is never parsed as JSON." }),
    latestItem: get("/items/latest", { returns: t.optional(Item), doc: "A 204 No Content or an empty body is no result." }),
    clearItems: put("/items/clear", { doc: "No result at all: a 204 is fine." }),
    itemExists: head("/items/{id}", { path: id, doc: "HEAD: only the status and the headers." }),
    itemOptions: options("/items", { doc: "OPTIONS." }),
    uploadAttachment: post("/items/{id}/attachments", {
      path: id,
      body: t.multipart({ caption: part.field({ optional: true }), file: part.file({ contentType: "text/csv" }) }),
      returns: StoredFile,
      doc: "A multipart body with typed parts: a required file and an optional caption.",
    }),
    getFile: get("/files/{+key}", { path: { key: t.string({ doc: "Slashes stay slashes; each segment is encoded." }) }, returns: StoredFile, doc: "Reserved expansion in a path." }),
    getLedger: get("/ledgers/{id}", {
      path: { id: t.int64() },
      query: { since: t.optional(t.int64()) },
      returns: Ledger,
      doc: "64-bit integers in a path, a query and a response.",
    }),
    createLedger: post("/ledgers", { body: Ledger, returns: Ledger, doc: "64-bit integers in a request body and a response." }),
    createProfile: post("/profiles", { body: NewProfile, returns: Profile, doc: "Fields with wire names." }),
    searchItems: get("/items/search", {
      query: {
        q: t.string(),
        tags: t.optional(t.list(t.string())),
        limit: t.optional(t.int()),
        archived: t.optional(t.bool()),
      },
      returns: t.list(Item),
      paginate: page.link(),
      doc: "Query serialization; the Link header names the next page.",
    }),
    listReports: get("/accounts/{account_id}/reports", {
      path: { accountId: t.string({ wire: "account_id", doc: "The path template names it account_id." }) },
      query: {
        perPage: t.optional(t.int({ wire: "per_page", doc: "Sent as per_page." })),
        sortKeys: t.optional(t.list(t.string(), { wire: "sort", doc: "Sent as sort, once per key." })),
      },
      headers: { requestId: t.optional(t.string({ wire: "x-request-id", doc: "Sent as the x-request-id header." })) },
      returns: t.list(Item),
      doc: "Parameters with a name in code and another on the wire.",
    }),
    listItems: get("/items", {
      query: { limit: t.optional(t.int()), cursor: t.optional(t.string()) },
      returns: ItemPage,
      paginate: page.cursor({ items: "items", next: "nextCursor", param: "cursor" }),
      doc: "Cursor pages.",
    }),
    listEvents: get("/events", {
      query: { limit: t.optional(t.int()), offset: t.optional(t.int()) },
      returns: EventPage,
      paginate: page.offset({ items: "events", param: "offset", limit: "limit" }),
      doc: "Offset pages.",
    }),
    listMembers: get("/members", {
      query: { limit: t.optional(t.int()), after: t.optional(t.string()) },
      returns: MemberPage,
      paginate: page.after({ items: "data", more: "hasMore", param: "after", id: "id" }),
      doc: "Pages that continue after the last item's id.",
    }),
    graphqlSearch: post("/graphql", {
      body: SearchRequest,
      returns: ItemPage,
      paginate: page.cursor({ items: "items", next: "nextCursor", body: "variables.after" }),
      doc: "Cursor pages whose cursor is a field nested in the request body.",
    }),
    startJob: post("/repos/{owner}/{repo}/jobs", {
      path: { owner: t.string(), repo: t.string() },
      query: { ref: t.optional(t.string()) },
      returns: Job,
      wait: poll({ poll: "getJob", param: "jobId", from: "id", field: "status", done: ["completed"], intervalMs: 20, timeoutMs: 5000 }),
      doc: "Starts a job; startJobAndWait polls getJob with the same owner, repo and ref and the job's int id.",
    }),
    getJob: get("/repos/{owner}/{repo}/jobs/{jobId}", {
      path: { owner: t.string(), repo: t.string(), jobId: t.int() },
      query: { ref: t.optional(t.string()) },
      returns: Job,
      doc: "A job and its status.",
    }),
  },
});
