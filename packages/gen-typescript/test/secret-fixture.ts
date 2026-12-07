// A definition with t.secret() in a model (alone, in a list, in an optional map) and in middleware config, to check that
// no generated SDK writes a secret value to a debug string. Every generator uses it.

import { extract, get, middleware, model, sdk, t } from "@sdkloom/core";
import type { Ir } from "@sdkloom/ir";

/** A value no test data contains by accident; a generated string must never include it. */
export const SENTINEL = "sk_live_SENTINEL_9f2c";
export const SENTINEL_LIST = "sk_live_LISTED_77ab";
export const SENTINEL_MAP = "sk_live_MAPPED_31de";
export const SENTINEL_OPTION = "sk_live_OPTION_5c01";

const Vault = model("Vault", {
  label: t.string(),
  token: t.secret(),
  backups: t.list(t.secret()),
  extra: t.optional(t.map(t.secret())),
});

const bearer = middleware("bearer", { config: { apiKey: t.secret({ doc: "API key." }), region: t.optional(t.string()) } }, async (req, next, ctx) =>
  next(req.withHeader("authorization", `Bearer ${ctx.config.apiKey}`)),
);

export const secretDefinition = sdk("Vaults", {
  servers: { production: "https://vaults.example.com" },
  use: [bearer],
  operations: {
    getVault: get("/vaults/{id}", { path: { id: t.string() }, returns: Vault }),
  },
});

export function secretIr(): { readonly ir: Ir; readonly middlewareSources: ReturnType<typeof extract>["middlewareSources"] } {
  const { ir, middlewareSources } = extract(secretDefinition);
  return { ir, middlewareSources };
}
