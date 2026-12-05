// Recipe: idempotencyKey — gives every POST and PATCH a random Idempotency-Key, so a retried create runs once.
// Added by `sdkloom recipe add idempotencyKey`. This file is yours now: change it as you need.
// Put it before retry in `use`: the key is set once and every retry of the call sends the same one.

import { middleware, randomUUID, t } from "@sdkloom/core";

export const idempotencyKey = middleware(
  "idempotencyKey",
  {
    doc: "Sends a random Idempotency-Key with every POST and PATCH that has none, so retrying it is safe.",
    config: { idempotencyHeader: t.optional(t.string({ doc: 'Header name. Defaults to "idempotency-key".' })) },
  },
  async (req, next, ctx) => {
    const name = ctx.config.idempotencyHeader ?? "idempotency-key";
    if (req.method !== "POST" && req.method !== "PATCH") return next(req);
    if (req.header(name) !== undefined) return next(req);
    return next(req.withHeader(name, randomUUID()));
  },
);
