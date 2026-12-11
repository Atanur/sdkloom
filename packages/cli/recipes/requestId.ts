// Recipe: requestId — gives every call a random request id header (x-request-id unless you name another), so a call can be
// found in the API's logs and in yours, and emits `http.request-id` with the id and the status the call got.
// Added by `sdkloom recipe add requestId`. This file is yours now: change it as you need.
// Put it first in `use`: every retry of the call then sends the same id.

import { middleware, randomUUID, t } from "@sdkloom/core";

export const requestId = middleware(
  "requestId",
  {
    doc: "Sends a random request id with every call that has none and reports it with the status.",
    config: { requestIdHeader: t.optional(t.string({ doc: 'Header name. Defaults to "x-request-id".' })) },
  },
  async (req, next, ctx) => {
    const name = ctx.config.requestIdHeader ?? "x-request-id";
    const id = req.header(name) ?? randomUUID();
    const response = await next(req.withHeader(name, id));
    ctx.emit("http.request-id", { operation: ctx.operation.name, requestId: id, status: response.status });
    return response;
  },
);
