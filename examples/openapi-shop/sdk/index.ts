// Imported from an OpenAPI 3.1.0 document by `sdkloom import openapi`. It is your definition now:
// review the names, add middleware (authentication, retries) and edit it as the API needs.
// Security scheme token: run `sdkloom recipe add bearer` and add it to `use`.

import { del, get, model, post, sdk, t, union } from "@sdkloom/core";

const Card = model("Card", { last4: t.string() });
const BankTransfer = model("BankTransfer", { iban: t.string() });
const PaymentMethod = union("PaymentMethod", "kind", { card: Card, bank_transfer: BankTransfer });
const Product = model("Product", { name: t.string({ doc: "Shown in the catalogue." }), price: t.number(), tags: t.optional(t.list(t.string())), attributes: t.optional(t.map(t.string())), id: t.string(), status: t.enum(["draft", "active", "archived"]), discount: t.optional(t.nullable(t.number())), createdAt: t.datetime(), payment: t.optional(PaymentMethod) });
const Category = model("Category", { slug: t.string(), parent: t.optional(t.map(t.string())) });
const NewProduct = model("NewProduct", { name: t.string({ doc: "Shown in the catalogue." }), price: t.number(), tags: t.optional(t.list(t.string())), attributes: t.optional(t.map(t.string())), category: t.optional(Category) });
const Problem = model("Problem", { title: t.string(), detail: t.optional(t.nullable(t.string())) });
const OrderEvent = model("OrderEvent", { orderId: t.string(), state: t.optional(t.string()) });

export default sdk("Shop", {
  doc: "A small shop API, imported to show the OpenAPI importer.",
  servers: { production: "https://eu.shop.example.com/v2", sandbox: "https://sandbox.shop.example.com/v2" },
  operations: {
    listProducts: get("/products", { query: { limit: t.optional(t.int()), cursor: t.optional(t.string()) }, headers: { "x-request-id": t.optional(t.string()) }, returns: t.list(Product), doc: "Lists products." }),
    createProduct: post("/products", { body: NewProduct, returns: Product, errors: { 422: { name: "UnprocessableEntity", type: Problem } } }),
    getProduct: get("/products/{productId}", { path: { productId: t.string({ doc: "The product's id." }) }, returns: Product, errors: { 404: "NotFound" } }),
    archiveProduct: del("/products/{productId}", { path: { productId: t.string({ doc: "The product's id." }) }, deprecated: "Deprecated in the OpenAPI document." }),
    getProductImage: get("/products/{productId}/image", { path: { productId: t.string({ doc: "The product's id." }) }, returns: t.bytes() }),
    uploadProductImage: post("/products/{productId}/image", { path: { productId: t.string({ doc: "The product's id." }) }, body: t.multipart() }),
    watchOrders: get("/orders/events", { events: OrderEvent }),
  },
});
