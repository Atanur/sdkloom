// Recipe: oauthClientCredentials — OAuth 2.0 client credentials (RFC 6749 section 4.4). Fetches an access token from
// tokenUrl with the client's id and secret (HTTP Basic, which every authorization server must accept, section 2.3.1),
// keeps it until 30 seconds before it expires, sends it as a bearer token, and on a 401 fetches a new one and tries once
// more. The token is kept per client, so every call made through one client shares it.
//
// Concurrency: one call at a time fetches a token. The first call to find no token takes a lease
// (ctx.state.setIfAbsent); the others wait for the token it stores instead of all asking tokenUrl at once. A 401 only
// forgets the token the failing call sent (ctx.state.deleteIf), never a fresh one another call stored in the meantime.
// Errors name the token endpoint's status, never its body, which may echo credentials.
// Added by `sdkloom recipe add oauthClientCredentials`. This file is yours now: change it as you need.

import { middleware, randomUUID, t } from "@sdkloom/core";

export const oauthClientCredentials = middleware(
  "oauthClientCredentials",
  {
    doc: "Gets OAuth 2.0 access tokens with the client credentials grant and sends them as bearer tokens.",
    auth: true,
    config: {
      clientId: t.string({ doc: "OAuth client id." }),
      clientSecret: t.credential({ doc: "OAuth client secret, or a function that returns it." }),
      tokenUrl: t.string({ doc: "The authorization server's token endpoint." }),
      scope: t.optional(t.string({ doc: "Space-separated scopes to ask for; the server's default when not set." })),
    },
  },
  async (req, next, ctx) => {
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      let token = ctx.state.get("oauthClientCredentials.token");
      let waitedMs = 0;
      while (token === undefined) {
        const lease = randomUUID();
        if (ctx.state.setIfAbsent("oauthClientCredentials.lease", lease, { ttlMs: 30000 })) {
          let failure = "";
          try {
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
            // The body of a refusal may echo the client's credentials: only its status goes into the error.
            if (answer.status !== 200) throw new Error(`oauthClientCredentials: the token endpoint answered ${answer.status}`);
            const granted = await answer.json();
            if (granted.access_token === undefined) throw new Error("oauthClientCredentials: the token response has no access_token");
            // expires_in is optional (section 5.1); without it, or when it is not a sensible number of seconds, the
            // token is kept for an hour. NaN fails every comparison, so text that is not a number is caught here too.
            let lifetimeSeconds = Number(String(granted.expires_in ?? 3600));
            if (!(lifetimeSeconds >= 1 && lifetimeSeconds <= 31536000)) lifetimeSeconds = 3600;
            // Drop the token 30 seconds before it expires; a short-lived token is kept for half its lifetime.
            const keepSeconds = lifetimeSeconds > 60 ? lifetimeSeconds - 30 : lifetimeSeconds / 2;
            ctx.state.set("oauthClientCredentials.token", granted.access_token, { ttlMs: Math.max(1000, Math.floor(keepSeconds * 1000)) });
          } catch (error) {
            failure = (error as Error).message;
          }
          ctx.state.deleteIf("oauthClientCredentials.lease", lease);
          if (failure !== "") throw new Error(failure);
          token = ctx.state.get("oauthClientCredentials.token");
        } else {
          // Another call is fetching the token: wait for it, or take the lease over when that call gives up.
          if (waitedMs >= 30000) throw new Error("oauthClientCredentials: timed out waiting for another call to fetch the token");
          await ctx.clock.sleep(20);
          waitedMs += 20;
          token = ctx.state.get("oauthClientCredentials.token");
        }
      }
      const sent = String(token ?? "");
      const response = await next(req.withHeader("authorization", `Bearer ${sent}`));
      if (response.status !== 401 || attempt === 2) return response;
      // The token was revoked or expired early: forget it, unless another call already replaced it, and try once more.
      ctx.state.deleteIf("oauthClientCredentials.token", sent);
    }
    throw new Error("oauthClientCredentials: no response");
  },
);
