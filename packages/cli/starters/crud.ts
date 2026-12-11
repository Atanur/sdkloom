// Starter: crud — a REST resource you can list, read, create, update and delete, with bearer authentication, typed
// errors and a request id on every call.
// Written by `sdkloom init --template crud`. This file is yours: rename the resource, add fields and operations.
// @recipes bearer, requestId

import { del, get, model, patch, post, sdk, t } from "@sdkloom/core";
import { bearer } from "./recipes/bearer.ts";
import { requestId } from "./recipes/requestId.ts";

const Problem = model("Problem", { message: t.string(), field: t.optional(t.string({ doc: "The field that was rejected." })) }, { doc: "Why a request was refused." });

const Item = model(
  "Item",
  {
    id: t.string({ doc: "Item id." }),
    name: t.string(),
    description: t.optional(t.string()),
    createdAt: t.datetime({ doc: "When the item was created." }),
  },
  { doc: "One item." },
);
const NewItem = model("NewItem", { name: t.string(), description: t.optional(t.string()) }, { doc: "An item to create." });
const ItemUpdate = model("ItemUpdate", { name: t.optional(t.string()), description: t.optional(t.string()) }, { doc: "The fields to change; the others stay." });

const id = { id: t.string({ doc: "Item id." }) };
const notFound = { 404: { name: "ItemNotFound", type: Problem } };

export default sdk("Items", {
  doc: "Create, read, update and delete items.",
  servers: { production: "https://api.example.com/v1" },
  use: [requestId, bearer],
  operations: {
    listItems: get("/items", { returns: t.list(Item), doc: "Lists every item." }),
    getItem: get("/items/{id}", { path: id, returns: Item, errors: notFound, doc: "Returns one item." }),
    createItem: post("/items", { body: NewItem, returns: Item, errors: { 422: { name: "InvalidItem", type: Problem } }, doc: "Creates an item." }),
    updateItem: patch("/items/{id}", { path: id, body: ItemUpdate, returns: Item, errors: notFound, doc: "Changes some fields of an item." }),
    deleteItem: del("/items/{id}", { path: id, errors: notFound, doc: "Deletes an item." }),
  },
});
