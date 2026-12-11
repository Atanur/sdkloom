// Recipe: basic — HTTP Basic authentication (RFC 7617): `Authorization: Basic base64(user:password)`.
// Added by `sdkloom recipe add basic`. This file is yours now: change it as you need.

import { middleware, t } from "@sdkloom/core";

export const basic = middleware(
  "basic",
  {
    doc: "Sends the user name and password with HTTP Basic authentication.",
    auth: true,
    config: { username: t.string({ doc: "User name." }), password: t.secret({ doc: "Password." }) },
  },
  async (req, next, ctx) => next(req.withHeader("authorization", `Basic ${btoa(`${ctx.config.username}:${ctx.config.password}`)}`)),
);
