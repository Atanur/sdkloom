// A definition that exercises every feature the TypeScript generator supports.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { del, extract, get, middleware, model, post, sdk, t, union } from "@sdkloom/core";
import type { GenerateInput, Kit } from "../src/index.ts";

const Card = model("Card", { last4: t.string() });
const Bank = model("Bank", { iban: t.string() });
const PaymentMethod = union("PaymentMethod", "type", { card: Card, bank: Bank }, { doc: "How an order is paid." });
const Order = model(
  "Order",
  {
    id: t.string({ doc: "Order id." }),
    amount: t.decimal(),
    currency: t.enum(["TRY", "USD"]),
    note: t.optional(t.nullable(t.string())),
    tags: t.list(t.string()),
    metadata: t.optional(t.map(t.string())),
    method: PaymentMethod,
    "created-at": t.datetime({ deprecated: "Use createdAt." }),
  },
  { doc: "An order." },
);
const NewOrder = model("NewOrder", { amount: t.decimal(), currency: t.enum(["TRY", "USD"]) });
const Problem = model("Problem", { message: t.string() });

const bearer = middleware("bearer", { config: { apiKey: t.secret({ doc: "API key." }) } }, async (req, next, ctx) =>
  next(req.withHeader("authorization", `Bearer ${ctx.config.apiKey}`)),
);

const retryOnce = middleware("retryOnce", { doc: "Retries a 503 once." }, async (req, next, ctx) => {
  const first = await next(req);
  if (first.status !== 503) return first;
  ctx.emit("retry", { operation: ctx.operation.name });
  return next(req);
});

export const definition = sdk("Payments", {
  doc: "Payments API.",
  servers: { production: "https://api.example.com/v1", sandbox: "https://sandbox.example.com/v1" },
  use: [bearer],
  operations: {
    getOrder: get("/orders/{id}", {
      path: { id: t.string({ doc: "Order id." }) },
      query: { expand: t.optional(t.list(t.string())) },
      returns: Order,
      errors: { 404: "NotFound" },
      use: [retryOnce],
      doc: "Returns one order.",
    }),
    createOrder: post("/orders", { body: NewOrder, returns: Order, errors: { 422: { name: "Invalid", type: Problem } } }),
    deleteOrder: del("/orders/{id}", { path: { id: t.string() }, deprecated: "Orders cannot be deleted any more." }),
    uploadReceipt: post("/orders/{id}/receipt", {
      path: { id: t.string() },
      headers: { "x-request-id": t.optional(t.string()) },
      body: t.stream(),
      stability: "beta",
    }),
    downloadReceipt: get("/orders/{id}/receipt", { path: { id: t.string() }, returns: t.bytes() }),
    countOrders: get("/orders/count", { returns: t.int() }),
  },
});

const KIT_DIR = join(import.meta.dirname, "..", "..", "..", "kits", "typescript");

export function loadKit(): Kit {
  const manifest = JSON.parse(readFileSync(join(KIT_DIR, "kit.json"), "utf8")) as { name: string; version: string; supports: string };
  const files = readdirSync(join(KIT_DIR, "src"), { recursive: true })
    .filter((path) => path.endsWith(".ts"))
    .sort()
    .map((path) => ({ path, text: readFileSync(join(KIT_DIR, "src", path), "utf8") }));
  return { name: manifest.name, version: manifest.version, supports: manifest.supports, files };
}

export function input(): GenerateInput {
  const { ir, middlewareSources } = extract(definition);
  return { ir, middlewareSources, kit: loadKit(), packageName: "@acme/payments", version: "1.2.3", sdkloomVersion: "0.1.0", source: "sdk/index.ts" };
}
