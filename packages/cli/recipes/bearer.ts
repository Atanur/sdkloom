// Recipe: bearer — sends `Authorization: Bearer <token>` on every request.
// Added by `sdkloom recipe add bearer`. This file is yours now: change it as you need.

import { middleware, t } from "@sdkloom/core";

export const bearer = middleware(
  "bearer",
  {
    doc: "Sends the token as `Authorization: Bearer <token>`.",
    auth: true,
    // A credential: the SDK user passes the token, or a function that returns a current one (Vault, AWS STS, a
    // workload identity), called before every request.
    config: { token: t.credential({ doc: "API token, or a function that returns it." }) },
  },
  async (req, next, ctx) => next(req.withHeader("authorization", `Bearer ${ctx.config.token}`)),
);
