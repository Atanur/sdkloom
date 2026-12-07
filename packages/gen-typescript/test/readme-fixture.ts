// An API with everything a README shows: a credential, an optional option, a required query parameter, a declared error,
// a paginated list and an operation that needs a request body. The README tests of all six generators use it.

import { extract, get, middleware, model, page, post, sdk, t } from "@sdkloom/core";

const Item = model("Item", { id: t.string(), name: t.string() });
const NewItem = model("NewItem", { name: t.string() });
const ItemPage = model("ItemPage", { items: t.list(Item), next: t.optional(t.nullable(t.string())) });
const Problem = model("Problem", { message: t.string() });

const auth = middleware(
  "auth",
  { config: { apiKey: t.secret({ doc: "Your API key." }), region: t.optional(t.string({ doc: "Data region." })) } },
  async (req, next, ctx) => next(req.withHeader("authorization", `Bearer ${ctx.config.apiKey}`)),
);

export const readmeDefinition = sdk("Shop", {
  doc: "The shop API.",
  servers: { production: "https://api.shop.example/v1", sandbox: "https://sandbox.shop.example/v1" },
  use: [auth],
  operations: {
    getItem: get("/items/{itemId}", {
      path: { itemId: t.string({ doc: "Item id." }) },
      query: { revision: t.int({ doc: "Revision to read." }) },
      returns: Item,
      errors: { 404: "NotFound" },
      doc: "Returns one item.",
    }),
    listItems: get("/items", {
      query: { cursor: t.optional(t.string()), limit: t.optional(t.int()) },
      returns: ItemPage,
      paginate: page.cursor({ items: "items", next: "next", param: "cursor" }),
      doc: "Lists items.",
    }),
    createItem: post("/items", { body: NewItem, returns: Item, errors: { 422: { name: "Invalid", type: Problem } }, doc: "Creates an item." }),
  },
});

export function readmeIr() {
  return extract(readmeDefinition);
}

/** An API without credentials, pagination or declared errors: the examples that remain. */
export const bareDefinition = sdk("Bare", {
  servers: { production: "https://bare.example" },
  operations: { ping: get("/ping", { returns: t.string() }), clear: post("/clear", {}) },
});
