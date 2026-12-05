// Recipe: apiVersionHeader — pins the API version the SDK was written for, Stripe-Version style.
// Added by `sdkloom recipe add apiVersionHeader`. This file is yours now: change it as you need.

import { middleware, t } from "@sdkloom/core";

export const apiVersionHeader = middleware(
  "apiVersionHeader",
  {
    doc: "Sends the API version in a header.",
    config: {
      apiVersion: t.string({ doc: 'API version, e.g. "2026-12-05".' }),
      apiVersionHeader: t.optional(t.string({ doc: 'Header name. Defaults to "api-version".' })),
    },
  },
  async (req, next, ctx) => next(req.withHeader(ctx.config.apiVersionHeader ?? "api-version", ctx.config.apiVersion)),
);
