// Recipe: rateLimit — follows the API's rate-limit headers: when a response says no requests are left in the window
// (x-ratelimit-remaining: 0), the next call waits until the window resets (x-ratelimit-reset, in seconds from now) instead
// of being refused. The wait is kept per client, so every call made through one client shares it, and capped at
// rateLimitMaxWaitMs. Pair it with retry, which handles the 429 a server sends when the limit was crossed anyway.
// Added by `sdkloom recipe add rateLimit`. This file is yours now: change the header names to what your API sends (some
// send the reset as a Unix time; subtract ctx.clock.now() / 1000 from it then).

import { middleware, t } from "@sdkloom/core";

export const rateLimit = middleware(
  "rateLimit",
  {
    doc: "Waits for the rate-limit window to reset when the API says no requests are left.",
    config: {
      rateLimitRemainingHeader: t.optional(t.string({ doc: 'Header with the requests left. Defaults to "x-ratelimit-remaining".' })),
      rateLimitResetHeader: t.optional(t.string({ doc: 'Header with the seconds until the window resets. Defaults to "x-ratelimit-reset".' })),
      rateLimitMaxWaitMs: t.optional(t.int({ doc: "Longest wait before a call. Defaults to 60000." })),
    },
  },
  async (req, next, ctx) => {
    const maxWaitMs = ctx.config.rateLimitMaxWaitMs ?? 60000;
    const until = ctx.state.get("rateLimit.until");
    if (until !== undefined) {
      const waitMs = Math.min(maxWaitMs, Math.max(0, Number(String(until)) - ctx.clock.now()));
      if (waitMs > 0) {
        ctx.emit("rate-limit.wait", { operation: ctx.operation.name, waitMs: waitMs });
        await ctx.clock.sleep(waitMs);
      }
      ctx.state.delete("rateLimit.until");
    }
    const response = await next(req);
    const remaining = response.header(ctx.config.rateLimitRemainingHeader ?? "x-ratelimit-remaining") ?? "";
    const reset = Number(response.header(ctx.config.rateLimitResetHeader ?? "x-ratelimit-reset") ?? "0");
    if (remaining.trim() === "0" && reset > 0) {
      const resetMs = Math.floor(reset * 1000);
      ctx.state.set("rateLimit.until", ctx.clock.now() + resetMs, { ttlMs: resetMs });
    }
    return response;
  },
);
