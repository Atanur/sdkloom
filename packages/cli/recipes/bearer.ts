// Recipe: bearer — sends `Authorization: Bearer <token>` on every request.
// Added by `sdkloom recipe add bearer`. This file is yours now: change it as you need.

import { middleware, t } from "@sdkloom/core";

export const bearer = middleware(
  "bearer",
  { doc: "Sends the token as `Authorization: Bearer <token>`.", config: { token: t.secret({ doc: "API token." }) } },
  async (req, next, ctx) => next(req.withHeader("authorization", `Bearer ${ctx.config.token}`)),
);
