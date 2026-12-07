// Names and shapes that broke generators in review: field names that shadow generated locals, union bodies and
// results, nullable unions, backslashes in docs and a nullable self-reference. Every generator must handle it.

import { extract, get, model, page, poll, post, put, sdk, t, union } from "@sdkloom/core";
import type { Ir } from "@sdkloom/ir";

const Leaf = model("Leaf", { value: t.string() });
// The size is sent as size_px, so the union Shape holds a model with a renamed field.
const Other = model("Other", { size: t.int({ wire: "size_px" }) });
const Shape = union("Shape", "kind", { leaf: Leaf, other: Other });
const Box = model(
  "Box",
  {
    data: t.list(t.string({ doc: 'A "quoted" value' })),
    other: t.string(),
    path: t.string({ doc: "A Windows path such as C:\\users\\x" }),
    value: t.string(),
    obj: t.optional(t.string()),
    shape: t.nullable(Shape),
    shapes: t.optional(t.nullable(t.list(Shape))),
    // Sent under other JSON names: a string, a union and a list of unions.
    replyTo: t.optional(t.string({ wire: "reply_to" })),
    chosen: t.optional(t.wire("chosen_shape", Shape)),
    pickedShapes: t.optional(t.nullable(t.list(Shape, { wire: "picked_shapes" }))),
    // Fields that are one of several JSON kinds; the list variant holds a model with a renamed field.
    contact: t.optional(t.oneOf(t.string(), t.list(Other))),
    flag: t.optional(t.nullable(t.oneOf(t.string(), t.int(), t.bool(), { name: "Flag", doc: "Text, a count or a switch." }))),
    flags: t.optional(t.map(t.oneOf(t.string(), t.int(), t.bool(), { name: "Flag", doc: "Text, a count or a switch." }))),
  },
  { doc: 'Ends with a quote: "' },
);

/** A page whose items are a union, with a required nullable cursor and a field named like the page. */
const BoxPage = model("BoxPage", { shapes: t.list(Shape), cursor: t.nullable(t.string()), boxPage: t.optional(t.string()) });

/** A request whose cursor is nested in the body (a GraphQL-style variables object). */
const ShapeFilter = model("ShapeFilter", { term: t.string(), after: t.optional(t.string()) });
const ShapeQuery = model("ShapeQuery", { text: t.string(), filter: ShapeFilter });

/** A run found by an int id under two path parameters, like a CI workflow run. */
const Run = model("Run", { id: t.int(), state: t.string() });

export const edgeDefinition = sdk("Edge", {
  servers: { production: "https://edge.example.com" },
  operations: {
    putShape: post("/shapes", { body: Shape, returns: Shape }),
    putShapes: post("/shapes/many", { body: t.list(Shape), returns: t.list(Shape) }),
    putBox: put("/boxes/{id}", { path: { id: t.string() }, headers: { "x-flag": t.optional(t.bool()) }, body: Box, returns: Box }),
    // Paginated with a path parameter, a body and a header: every argument outlives the iterator.
    searchShapes: post("/boxes/{id}/shapes", {
      path: { id: t.string() },
      query: { cursor: t.optional(t.string()), "page-size": t.optional(t.int()) },
      headers: { "x-flag": t.optional(t.bool()) },
      body: Box,
      returns: BoxPage,
      paginate: page.cursor({ items: "shapes", next: "cursor", param: "cursor" }),
    }),
    listShapes: get("/shapes", {
      query: { offset: t.optional(t.int()), limit: t.optional(t.int()) },
      returns: BoxPage,
      paginate: page.offset({ items: "shapes", param: "offset", limit: "limit" }),
    }),
    // Link-header pagination: a page field with a path parameter, and a bare list without parameters.
    browseShapes: get("/boxes/{id}/browse", { path: { id: t.string() }, returns: BoxPage, paginate: page.link({ items: "shapes" }) }),
    everyShape: get("/shapes/every", { returns: t.list(Shape), paginate: page.link() }),
    // A long-running operation whose poll operation also takes optional named parameters.
    startBox: post("/boxes", { body: Box, returns: Box, wait: poll({ poll: "getBox", param: "id", from: "value", field: "other", done: ["ready"], intervalMs: 10, timeoutMs: 100 }) }),
    getBox: get("/boxes/{id}", { path: { id: t.string() }, query: { expand: t.optional(t.bool()) }, returns: Box }),
    // The cursor is a field nested in the request body.
    queryShapes: post("/shapes/query", { body: ShapeQuery, returns: BoxPage, paginate: page.cursor({ items: "shapes", next: "cursor", body: "filter.after" }) }),
    // A long-running operation whose poll operation takes two path parameters and an int id; the optional ref is kept.
    startRun: post("/orgs/{owner}/{repo}/runs", {
      path: { owner: t.string(), repo: t.string() },
      query: { ref: t.optional(t.string()) },
      returns: Run,
      wait: poll({ poll: "getRun", param: "runId", from: "id", field: "state", done: ["done"], intervalMs: 10, timeoutMs: 100 }),
    }),
    getRun: get("/orgs/{owner}/{repo}/runs/{runId}", { path: { owner: t.string(), repo: t.string(), runId: t.int() }, query: { ref: t.optional(t.string()) }, returns: Run }),
    // A multipart body with a path parameter.
    uploadToBox: post("/boxes/{id}/files", { path: { id: t.string() }, body: t.multipart(), returns: Box }),
    // A {+name} path parameter spans segments.
    getByKey: get("/stored/{+key}", { path: { key: t.string() }, returns: Shape }),
    // Parameters with a name in code and another on the wire, in every location.
    getReport: get("/reports/{report_id}", {
      path: { reportId: t.string({ wire: "report_id" }) },
      query: { perPage: t.optional(t.int({ wire: "per_page" })), sortKeys: t.optional(t.list(t.string(), { wire: "sort" })) },
      headers: { requestId: t.optional(t.string({ wire: "x-request-id" })) },
      returns: Shape,
    }),
    // Event streams: typed data (a union) and text data, with a path parameter.
    watchShapes: get("/boxes/{id}/shapes/events", { path: { id: t.string() }, events: Shape }),
    watchLog: get("/log", { events: t.string() }),
  },
});

/** The edge IR plus a nullable self-reference (Box.next), which the TypeScript definition API cannot express directly. */
export function edgeIr(): Ir {
  const { ir } = extract(edgeDefinition);
  return {
    ...ir,
    types: ir.types.map((named) =>
      named.name === "Box" && named.type.kind === "object"
        ? { ...named, type: { ...named.type, fields: [...named.type.fields, { name: "next", type: { kind: "ref", name: "Box" }, optional: false, nullable: true }] } }
        : named,
    ),
  };
}
