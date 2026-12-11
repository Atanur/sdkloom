// Recipe: apiKeyHeader — sends an API key in a header, `x-api-key` unless you choose another one.
// Added by `sdkloom recipe add apiKeyHeader`. This file is yours now: change it as you need.

import { middleware, t } from "@sdkloom/core";

export const apiKeyHeader = middleware(
  "apiKeyHeader",
  {
    doc: "Sends the API key in a header.",
    auth: true,
    config: {
      apiKey: t.secret({ doc: "API key." }),
      apiKeyHeader: t.optional(t.string({ doc: 'Header name. Defaults to "x-api-key".' })),
    },
  },
  async (req, next, ctx) => next(req.withHeader(ctx.config.apiKeyHeader ?? "x-api-key", ctx.config.apiKey)),
);
