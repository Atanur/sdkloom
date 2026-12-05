// Recipe: oauthClientCredentials — OAuth 2.0 client credentials (RFC 6749 section 4.4). Fetches an access token from
// tokenUrl with the client's id and secret (HTTP Basic, which every authorization server must accept, section 2.3.1),
// keeps it until 30 seconds before it expires, sends it as a bearer token, and on a 401 fetches a new one and tries once
// more. The token is kept per client, so every call made through one client shares it.
// Added by `sdkloom recipe add oauthClientCredentials`. This file is yours now: change it as you need.

import { middleware, t } from "@sdkloom/core";

export const oauthClientCredentials = middleware(
  "oauthClientCredentials",
  {
    doc: "Gets OAuth 2.0 access tokens with the client credentials grant and sends them as bearer tokens.",
    config: {
      clientId: t.string({ doc: "OAuth client id." }),
      clientSecret: t.secret({ doc: "OAuth client secret." }),
      tokenUrl: t.string({ doc: "The authorization server's token endpoint." }),
      scope: t.optional(t.string({ doc: "Space-separated scopes to ask for; the server's default when not set." })),
    },
  },
  async (req, next, ctx) => {
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      let token = ctx.state.get("oauthClientCredentials.token");
      if (token === undefined) {
        // The client id and secret are form-encoded before Basic encoding (RFC 6749 section 2.3.1).
        const credentials = btoa(encodeURIComponent(ctx.config.clientId) + ":" + encodeURIComponent(ctx.config.clientSecret));
        let form = "grant_type=client_credentials";
        if (ctx.config.scope !== undefined) form += "&scope=" + encodeURIComponent(ctx.config.scope);
        const tokenRequest = ctx
          .request("POST", ctx.config.tokenUrl)
          .withHeader("authorization", `Basic ${credentials}`)
          .withHeader("content-type", "application/x-www-form-urlencoded")
          .withHeader("accept", "application/json")
          .withBody(form);
        const answer = await ctx.send(tokenRequest);
        if (answer.status !== 200) throw new Error(`oauthClientCredentials: the token endpoint answered ${answer.status}: ${await answer.text()}`);
        const granted = await answer.json();
        token = granted.access_token;
        if (token === undefined) throw new Error("oauthClientCredentials: the token response has no access_token");
        // expires_in is optional (section 5.1); without it the token is kept for an hour.
        const lifetimeSeconds = Number(String(granted.expires_in ?? 3600));
        ctx.state.set("oauthClientCredentials.token", token, { ttlMs: Math.max(0, Math.floor((lifetimeSeconds - 30) * 1000)) });
      }
      const response = await next(req.withHeader("authorization", `Bearer ${token}`));
      if (response.status !== 401 || attempt === 2) return response;
      // The token was revoked or expired early: forget it and try once more with a new one.
      ctx.state.delete("oauthClientCredentials.token");
    }
    throw new Error("oauthClientCredentials: no response");
  },
);
