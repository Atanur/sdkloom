// Recipe: timing — emits `http.request` with the operation, status and duration of every call.
// Connect it to your logs or metrics with the client's `onEvent` option.
// Added by `sdkloom recipe add timing`. This file is yours now: change it as you need.

import { middleware } from "@sdkloom/core";

export const timing = middleware("timing", { doc: "Emits http.request with the status and duration of every call." }, async (req, next, ctx) => {
  const start = ctx.clock.now();
  const response = await next(req);
  ctx.emit("http.request", { operation: ctx.operation.name, method: req.method, status: response.status, ms: ctx.clock.now() - start });
  return response;
});
