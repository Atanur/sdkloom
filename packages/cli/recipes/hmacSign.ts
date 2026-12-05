// Recipe: hmacSign — signs every request with HMAC-SHA256 over its timestamp, method, URL and body.
// Added by `sdkloom recipe add hmacSign`. This file is yours now: change the signed text and headers to what your API
// expects (the signed text here is "<timestamp>\n<METHOD>\n<url>\n<body>", the signature lower-case hex).

import { hmacSha256Hex, middleware, t } from "@sdkloom/core";

export const hmacSign = middleware(
  "hmacSign",
  {
    doc: "Signs each request with HMAC-SHA256 and sends the signature and its timestamp in headers.",
    config: {
      signingSecret: t.secret({ doc: "The shared secret the API gave you." }),
      signatureHeader: t.optional(t.string({ doc: 'Header for the signature. Defaults to "x-signature".' })),
      timestampHeader: t.optional(t.string({ doc: 'Header for the Unix time in seconds. Defaults to "x-timestamp".' })),
    },
  },
  async (req, next, ctx) => {
    const timestamp = String(Math.floor(ctx.clock.now() / 1000));
    const signed = timestamp + "\n" + req.method + "\n" + req.url + "\n" + req.text();
    const signature = hmacSha256Hex(ctx.config.signingSecret, signed);
    return next(req.withHeader(ctx.config.timestampHeader ?? "x-timestamp", timestamp).withHeader(ctx.config.signatureHeader ?? "x-signature", signature));
  },
);
