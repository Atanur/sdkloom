// Recipe: retry — retries 429 and 5xx responses with exponential backoff and full jitter, honours `Retry-After`
// (in seconds), and only retries requests that are safe to repeat: everything except POST and PATCH, unless the
// request carries an `idempotency-key` header.
// Added by `sdkloom recipe add retry`. This file is yours now: change it as you need.

import { middleware, t } from "@sdkloom/core";

export const retry = middleware(
  "retry",
  {
    doc: "Retries 429 and 5xx responses with exponential backoff.",
    config: {
      maxRetries: t.optional(t.int({ doc: "Retries after the first attempt. Defaults to 2." })),
      retryBaseMs: t.optional(t.int({ doc: "Wait before the first retry, doubled for each one. Defaults to 100." })),
      retryJitter: t.optional(t.bool({ doc: "Wait a random part of the backoff, so clients do not retry in step. Defaults to true." })),
    },
  },
  async (req, next, ctx) => {
    const maxRetries = ctx.config.maxRetries ?? 2;
    const baseMs = ctx.config.retryBaseMs ?? 100;
    const jitter = ctx.config.retryJitter ?? true;
    const repeatable = (req.method !== "POST" && req.method !== "PATCH") || req.header("idempotency-key") !== undefined;
    let response = await next(req);
    for (let attempt = 1; repeatable && attempt <= maxRetries && (response.status === 429 || response.status >= 500); attempt += 1) {
      let waitMs = baseMs * 2 ** (attempt - 1);
      const retryAfter = response.header("retry-after");
      if (retryAfter !== undefined && Number(retryAfter) >= 0) {
        waitMs = Number(retryAfter) * 1000;
      } else if (jitter) {
        waitMs = Math.random() * waitMs;
      }
      ctx.emit("retry", { operation: ctx.operation.name, attempt, status: response.status, waitMs: Math.floor(waitMs) });
      await ctx.clock.sleep(waitMs);
      response = await next(req);
    }
    return response;
  },
);
