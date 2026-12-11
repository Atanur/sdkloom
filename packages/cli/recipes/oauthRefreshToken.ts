// Recipe: oauthRefreshToken — OAuth 2.0 refresh token grant (RFC 6749 section 6). Trades a refresh token for an access
// token at tokenUrl, keeps the access token until 30 seconds before it expires, sends it as a bearer token, and on a 401
// refreshes once and tries again. When the server rotates the refresh token (returns a new refresh_token), the new one
// is kept for the next refresh. A public client (no clientSecret) sends its client_id in the form (section 3.2.1).
//
// Concurrency: one call at a time refreshes (a lease taken with ctx.state.setIfAbsent); the others wait for its token,
// which matters doubly with rotation, where a second refresh with the old token would be refused. A 401 only forgets the
// token the failing call sent (ctx.state.deleteIf). Errors name the status, never the token endpoint's body.
// Added by `sdkloom recipe add oauthRefreshToken`. This file is yours now: change it as you need.

import { middleware, randomUUID, t } from "@sdkloom/core";

export const oauthRefreshToken = middleware(
  "oauthRefreshToken",
  {
    doc: "Gets OAuth 2.0 access tokens with the refresh token grant and sends them as bearer tokens.",
    auth: true,
    config: {
      clientId: t.string({ doc: "OAuth client id." }),
      clientSecret: t.optional(t.credential({ doc: "OAuth client secret; leave it out for a public client." })),
      refreshToken: t.credential({ doc: "The refresh token, or a function that returns it." }),
      tokenUrl: t.string({ doc: "The authorization server's token endpoint." }),
      scope: t.optional(t.string({ doc: "Space-separated scopes to ask for; the original grant's when not set." })),
    },
  },
  async (req, next, ctx) => {
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      let token = ctx.state.get("oauthRefreshToken.token");
      let waitedMs = 0;
      while (token === undefined) {
        const lease = randomUUID();
        if (ctx.state.setIfAbsent("oauthRefreshToken.lease", lease, { ttlMs: 30000 })) {
          let failure = "";
          try {
            // A rotated refresh token replaces the configured one.
            const refresh = String(ctx.state.get("oauthRefreshToken.refresh") ?? ctx.config.refreshToken);
            let form = "grant_type=refresh_token&refresh_token=" + encodeURIComponent(refresh);
            if (ctx.config.scope !== undefined) form += "&scope=" + encodeURIComponent(ctx.config.scope);
            let tokenRequest = ctx
              .request("POST", ctx.config.tokenUrl)
              .withHeader("content-type", "application/x-www-form-urlencoded")
              .withHeader("accept", "application/json");
            if (ctx.config.clientSecret !== undefined) {
              const credentials = btoa(encodeURIComponent(ctx.config.clientId) + ":" + encodeURIComponent(ctx.config.clientSecret ?? ""));
              tokenRequest = tokenRequest.withHeader("authorization", `Basic ${credentials}`);
            } else {
              form += "&client_id=" + encodeURIComponent(ctx.config.clientId);
            }
            const answer = await ctx.send(tokenRequest.withBody(form));
            if (answer.status !== 200) throw new Error(`oauthRefreshToken: the token endpoint answered ${answer.status}`);
            const granted = await answer.json();
            if (granted.access_token === undefined) throw new Error("oauthRefreshToken: the token response has no access_token");
            if (granted.refresh_token !== undefined) ctx.state.set("oauthRefreshToken.refresh", granted.refresh_token);
            let lifetimeSeconds = Number(String(granted.expires_in ?? 3600));
            if (!(lifetimeSeconds >= 1 && lifetimeSeconds <= 31536000)) lifetimeSeconds = 3600;
            const keepSeconds = lifetimeSeconds > 60 ? lifetimeSeconds - 30 : lifetimeSeconds / 2;
            ctx.state.set("oauthRefreshToken.token", granted.access_token, { ttlMs: Math.max(1000, Math.floor(keepSeconds * 1000)) });
          } catch (error) {
            failure = (error as Error).message;
          }
          ctx.state.deleteIf("oauthRefreshToken.lease", lease);
          if (failure !== "") throw new Error(failure);
          token = ctx.state.get("oauthRefreshToken.token");
        } else {
          if (waitedMs >= 30000) throw new Error("oauthRefreshToken: timed out waiting for another call to refresh the token");
          await ctx.clock.sleep(20);
          waitedMs += 20;
          token = ctx.state.get("oauthRefreshToken.token");
        }
      }
      const sent = String(token ?? "");
      const response = await next(req.withHeader("authorization", `Bearer ${sent}`));
      if (response.status !== 401 || attempt === 2) return response;
      ctx.state.deleteIf("oauthRefreshToken.token", sent);
    }
    throw new Error("oauthRefreshToken: no response");
  },
);
