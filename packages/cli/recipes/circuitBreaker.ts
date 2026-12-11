// Recipe: circuitBreaker — stops calling an API that keeps failing. After circuitFailureThreshold calls in a row fail
// (a 5xx answer), the circuit opens: for circuitCooldownMs every call fails at once without reaching the API, then one call
// is let through again; a success closes the circuit. The count is kept per client. Put it before retry in `use`, so one
// call that retries counts once.
// Added by `sdkloom recipe add circuitBreaker`. This file is yours now: change what counts as a failure as you need.

import { middleware, t } from "@sdkloom/core";

export const circuitBreaker = middleware(
  "circuitBreaker",
  {
    doc: "Fails fast for a while after the API answered 5xx several times in a row.",
    config: {
      circuitFailureThreshold: t.optional(t.int({ doc: "Failed calls in a row that open the circuit. Defaults to 5." })),
      circuitCooldownMs: t.optional(t.int({ doc: "How long the circuit stays open. Defaults to 30000." })),
    },
  },
  async (req, next, ctx) => {
    const threshold = ctx.config.circuitFailureThreshold ?? 5;
    const cooldownMs = ctx.config.circuitCooldownMs ?? 30000;
    if (ctx.state.get("circuitBreaker.open") !== undefined) {
      ctx.emit("circuit.rejected", { operation: ctx.operation.name });
      throw new Error("circuitBreaker: the API failed " + String(threshold) + " times in a row; calls are paused for up to " + String(cooldownMs) + " ms");
    }
    const response = await next(req);
    if (response.status < 500) {
      ctx.state.delete("circuitBreaker.failures");
      return response;
    }
    const failures = Number(String(ctx.state.get("circuitBreaker.failures") ?? 0)) + 1;
    if (failures >= threshold) {
      ctx.state.delete("circuitBreaker.failures");
      ctx.state.set("circuitBreaker.open", true, { ttlMs: cooldownMs });
      ctx.emit("circuit.open", { operation: ctx.operation.name, failures: failures, cooldownMs: cooldownMs });
    } else {
      ctx.state.set("circuitBreaker.failures", failures);
    }
    return response;
  },
);
