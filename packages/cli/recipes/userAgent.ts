// Recipe: userAgent — identifies the SDK in `User-Agent`, e.g. `acme-payments/1.2.0 (python)`.
// Added by `sdkloom recipe add userAgent`. This file is yours now: change it as you need.

import { middleware } from "@sdkloom/core";

export const userAgent = middleware("userAgent", { doc: "Identifies the SDK, its version and language in User-Agent." }, async (req, next, ctx) =>
  next(req.withHeader("user-agent", `${ctx.sdk.name}/${ctx.sdk.version} (${ctx.sdk.language})`)),
);
