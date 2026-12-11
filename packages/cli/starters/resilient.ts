// Starter: resilient — a write API called from production services: bearer authentication, a request id per call,
// idempotency keys on creates, retries with backoff, the API's rate-limit headers respected, and a circuit breaker that
// stops calling an API that keeps failing. Each middleware is a recipe copied into sdk/recipes as your own source.
// Written by `sdkloom init --template resilient`. The order of `use` matters: see the comment at the top of each recipe.
// @recipes bearer, requestId, idempotencyKey, circuitBreaker, rateLimit, retry

import { get, model, post, sdk, t } from "@sdkloom/core";
import { bearer } from "./recipes/bearer.ts";
import { circuitBreaker } from "./recipes/circuitBreaker.ts";
import { idempotencyKey } from "./recipes/idempotencyKey.ts";
import { rateLimit } from "./recipes/rateLimit.ts";
import { requestId } from "./recipes/requestId.ts";
import { retry } from "./recipes/retry.ts";

const Transfer = model("Transfer", { id: t.string({ doc: "Transfer id." }), amountCents: t.int(), status: t.enum(["pending", "done", "failed"]) }, { doc: "A money transfer." });
const NewTransfer = model("NewTransfer", { amountCents: t.int({ doc: "Amount in cents." }), to: t.string({ doc: "The receiving account." }) });

export default sdk("Transfers", {
  doc: "Send and look up transfers.",
  servers: { production: "https://api.example.com/v1" },
  use: [requestId, bearer, idempotencyKey, circuitBreaker, rateLimit, retry],
  operations: {
    createTransfer: post("/transfers", { body: NewTransfer, returns: Transfer, errors: { 409: "DuplicateTransfer" }, doc: "Sends money; retried safely with the same idempotency key." }),
    getTransfer: get("/transfers/{id}", { path: { id: t.string() }, returns: Transfer, errors: { 404: "TransferNotFound" }, doc: "Returns one transfer." }),
  },
});
