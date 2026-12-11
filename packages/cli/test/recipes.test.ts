import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { extract, get, hmacSha256Hex, sdk, testMiddleware, type MiddlewareDef } from "@sdkloom/core";
import { transpileMiddleware } from "@sdkloom/transpile";
import { apiKeyHeader } from "../recipes/apiKeyHeader.ts";
import { apiVersionHeader } from "../recipes/apiVersionHeader.ts";
import { basic } from "../recipes/basic.ts";
import { bearer } from "../recipes/bearer.ts";
import { hmacSign } from "../recipes/hmacSign.ts";
import { idempotencyKey } from "../recipes/idempotencyKey.ts";
import { oauthClientCredentials } from "../recipes/oauthClientCredentials.ts";
import { oauthRefreshToken } from "../recipes/oauthRefreshToken.ts";
import { retry } from "../recipes/retry.ts";
import { timing } from "../recipes/timing.ts";
import { userAgent } from "../recipes/userAgent.ts";
import { createState, type Clock } from "../../../kits/typescript/src/context.ts";
import { HttpRequest, HttpResponse } from "../../../kits/typescript/src/http.ts";

const RECIPES = join(import.meta.dirname, "..", "recipes");

test("every recipe is inside the subset and transpiles to every target language", async () => {
  const files = readdirSync(RECIPES).filter((file) => file.endsWith(".ts"));
  assert.ok(files.length >= 7, files.join(", "));
  for (const file of files) {
    const module = (await import(pathToFileURL(join(RECIPES, file)).href)) as Record<string, MiddlewareDef>;
    const recipe = module[file.replace(/\.ts$/, "")];
    assert.equal(recipe?.kind, "middleware", `${file} exports ${file.replace(/\.ts$/, "")}`);
    if (recipe === undefined) continue;
    const { ir, middlewareSources } = extract(sdk("Recipe", { servers: { production: "https://api.test" }, use: [recipe], operations: { ping: get("/ping") } }));
    const source = middlewareSources.get(recipe.name) ?? "";
    const config = ir.middlewares[0]?.config ?? [];
    for (const target of ["python", "java", "go", "rust", "csharp"] as const) {
      assert.doesNotThrow(() => transpileMiddleware({ name: recipe.name, source, config }, target), `${file} → ${target}`);
    }
  }
});

test("auth recipes set their headers", async () => {
  const header = async (recipe: MiddlewareDef, config: Record<string, unknown>, name: string): Promise<string | undefined> =>
    (await testMiddleware(recipe, { config, answers: [{ status: 200 }] })).requests[0]?.header(name);

  assert.equal(await header(bearer, { token: "t1" }, "authorization"), "Bearer t1");
  assert.equal(await header(basic, { username: "Aladdin", password: "open sesame" }, "authorization"), "Basic QWxhZGRpbjpvcGVuIHNlc2FtZQ==");
  assert.equal(await header(apiKeyHeader, { apiKey: "k" }, "x-api-key"), "k");
  assert.equal(await header(apiKeyHeader, { apiKey: "k", apiKeyHeader: "x-key" }, "x-key"), "k");
  assert.equal(await header(apiVersionHeader, { apiVersion: "2026-12-05" }, "api-version"), "2026-12-05");
  assert.equal(await header(apiVersionHeader, { apiVersion: "1", apiVersionHeader: "stripe-version" }, "stripe-version"), "1");
});

test("userAgent names the SDK, its version and language", async () => {
  const run = await testMiddleware(userAgent, { sdk: { name: "acme-payments", version: "1.2.0", language: "python" }, answers: [{ status: 200 }] });

  assert.equal(run.requests[0]?.header("user-agent"), "acme-payments/1.2.0 (python)");
});

test("timing reports the duration of each call", async () => {
  const run = await testMiddleware(timing, { request: { method: "POST" }, answers: [{ status: 201 }] });

  assert.deepEqual(run.events, [{ name: "http.request", fields: { operation: "testOperation", method: "POST", status: 201, ms: 0 } }]);
});

test("retry backs off exponentially, honours Retry-After and stops at maxRetries", async () => {
  const run = await testMiddleware(retry, {
    config: { retryJitter: false, maxRetries: 3 },
    answers: [{ status: 503 }, { status: 429, headers: [["Retry-After", "2"]] }, { status: 500 }, { status: 500 }],
  });

  assert.equal(run.response?.status, 500);
  assert.equal(run.requests.length, 4);
  assert.deepEqual(run.events.map((event) => event.fields["waitMs"]), [100, 2000, 400]);
  assert.equal(run.clock, 2500);
});

test("retry caps Retry-After and ignores an empty one", async () => {
  const run = await testMiddleware(retry, {
    config: { retryJitter: false, maxRetries: 3, retryMaxWaitMs: 5000 },
    answers: [{ status: 503, headers: [["Retry-After", "99999999"]] }, { status: 503, headers: [["Retry-After", "Infinity"]] }, { status: 503, headers: [["Retry-After", ""]] }, { status: 200 }],
  });

  assert.deepEqual(run.events.map((event) => event.fields["waitMs"]), [5000, 5000, 400]);
});

test("retry repeats POST and PATCH only with an idempotency key, and jitter stays inside the backoff", async () => {
  const post = await testMiddleware(retry, { request: { method: "POST" }, answers: [{ status: 503 }, { status: 200 }] });
  const keyed = await testMiddleware(retry, { request: { method: "POST", headers: [["Idempotency-Key", "k1"]] }, answers: [{ status: 503 }, { status: 200 }] });
  const jittered = await testMiddleware(retry, { config: { retryBaseMs: 1000 }, answers: [{ status: 503 }, { status: 200 }] });

  assert.deepEqual([post.response?.status, post.requests.length], [503, 1]);
  assert.deepEqual([keyed.response?.status, keyed.requests.length], [200, 2]);
  const waited = Number(jittered.events[0]?.fields["waitMs"]);
  assert.ok(waited >= 0 && waited <= 1000, String(waited));
});

test("recipe list shows every recipe; recipe add copies one into sdk/recipes and never overwrites", async () => {
  const { mkdtempSync, existsSync, readFileSync, rmSync, mkdirSync } = await import("node:fs");
  const { run } = await import("../src/run.ts");
  mkdirSync(join(import.meta.dirname, "..", "..", "..", ".tmp"), { recursive: true });
  const root = mkdtempSync(join(import.meta.dirname, "..", "..", "..", ".tmp", "recipes-"));
  const sdkloom = async (...argv: string[]): Promise<{ code: number; out: string[]; err: string[] }> => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await run(argv, { cwd: root, out: (line) => out.push(line), err: (line) => err.push(line) });
    return { code, out, err };
  };
  try {
    const list = await sdkloom("recipe", "list");
    assert.equal(list.code, 0);
    assert.ok(list.out.some((line) => /^ {2}retry +Retries 429 and 5xx responses with exponential backoff\.$/.test(line)), list.out.join("\n"));

    const added = await sdkloom("recipe", "add", "retry");
    assert.equal(added.code, 0, added.err.join("\n"));
    assert.equal(readFileSync(join(root, "sdk", "recipes", "retry.ts"), "utf8"), readFileSync(join(RECIPES, "retry.ts"), "utf8"));
    assert.ok(added.out.includes('  import { retry } from "./recipes/retry.ts";'), added.out.join("\n"));

    const again = await sdkloom("recipe", "add", "retry");
    assert.equal(again.code, 1);
    assert.match(again.err.join("\n"), /sdk\/recipes\/retry\.ts already exists; not overwriting it/);

    const unknown = await sdkloom("recipe", "add", "nope");
    assert.equal(unknown.code, 1);
    assert.match(unknown.err.join("\n"), /unknown recipe nope; available: apiKeyHeader, apiVersionHeader, basic, bearer, circuitBreaker, hmacSign, idempotencyKey, oauthClientCredentials, oauthRefreshToken, rateLimit, requestId, retry, timing, userAgent/);
    assert.equal(existsSync(join(root, "sdk", "recipes", "nope.ts")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("oauthClientCredentials fetches a token with Basic client authentication, reuses it and refreshes it on 401", async () => {
  const config = { clientId: "app 1", clientSecret: "s:cret", tokenUrl: "https://auth.test/token", scope: "read write" };
  const token = (name: string, expiresIn?: number) => ({ status: 200, json: { access_token: name, token_type: "Bearer", ...(expiresIn === undefined ? {} : { expires_in: expiresIn }) } });
  const first = await testMiddleware(oauthClientCredentials, { config, answers: [{ status: 200 }], sendAnswers: [token("t1", 3600)] });

  const tokenRequest = first.sent[0];
  assert.equal(tokenRequest?.method, "POST");
  assert.equal(tokenRequest?.url, "https://auth.test/token");
  assert.equal(tokenRequest?.header("authorization"), `Basic ${btoa("app%201:s%3Acret")}`);
  assert.equal(tokenRequest?.header("content-type"), "application/x-www-form-urlencoded");
  assert.equal((tokenRequest as { body?: string } | undefined)?.body, "grant_type=client_credentials&scope=read%20write");
  assert.equal(first.requests[0]?.header("authorization"), "Bearer t1");

  const reused = await testMiddleware(oauthClientCredentials, { config, after: first, advanceMs: 3_000_000, answers: [{ status: 200 }], sendAnswers: [token("t2")] });
  assert.equal(reused.sent.length, 0, "the token is reused while it is valid");
  assert.equal(reused.requests[0]?.header("authorization"), "Bearer t1");

  const expired = await testMiddleware(oauthClientCredentials, { config, after: reused, advanceMs: 600_000, answers: [{ status: 200 }], sendAnswers: [token("t2")] });
  assert.equal(expired.sent.length, 1, "a token is dropped 30 s before it expires");
  assert.equal(expired.requests[0]?.header("authorization"), "Bearer t2");

  const revoked = await testMiddleware(oauthClientCredentials, { config, after: expired, answers: [{ status: 401 }, { status: 200 }], sendAnswers: [token("t3")] });
  assert.deepEqual(revoked.requests.map((request) => request.header("authorization")), ["Bearer t2", "Bearer t3"]);
  assert.equal(revoked.response?.status, 200);

  const refused = await testMiddleware(oauthClientCredentials, { config: { ...config, scope: undefined }, answers: [{ status: 200 }], sendAnswers: [{ status: 400, json: { error: "invalid_client" } }] });
  assert.equal(String(refused.error), "Error: oauthClientCredentials: the token endpoint answered 400");
  assert.equal((refused.sent[0] as { body?: string } | undefined)?.body, "grant_type=client_credentials");
});

test("idempotencyKey gives POST and PATCH a random key once, keeps a given key and leaves other methods alone", async () => {
  const key = async (method: string, headers: readonly (readonly [string, string])[] = [], config: Record<string, unknown> = {}): Promise<string | undefined> =>
    (await testMiddleware(idempotencyKey, { config, request: { method, headers }, answers: [{ status: 200 }] })).requests[0]?.header(String(config["idempotencyHeader"] ?? "idempotency-key"));
  const first = await key("POST");
  const second = await key("POST");

  assert.match(first ?? "", /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.ok(first !== second);
  assert.match((await key("PATCH", [], { idempotencyHeader: "x-request-key" })) ?? "", /^[0-9a-f-]{36}$/);
  assert.equal(await key("POST", [["Idempotency-Key", "mine"]]), "mine");
  assert.equal(await key("GET"), undefined);
});

test("hmacSign signs timestamp, method, URL and body with HMAC-SHA256", async () => {
  const run = await testMiddleware(hmacSign, {
    config: { signingSecret: "s3cret" },
    request: { method: "POST", url: "https://api.test/payments", body: '{"amount":"10.00"}' },
    advanceMs: 1_764_928_800_000,
    answers: [{ status: 200 }],
  });
  const sent = run.requests[0];

  assert.equal(sent?.header("x-timestamp"), "1764928800");
  assert.equal(sent?.header("x-signature"), hmacSha256Hex("s3cret", '1764928800\nPOST\nhttps://api.test/payments\n{"amount":"10.00"}'));
  assert.match(sent?.header("x-signature") ?? "", /^[0-9a-f]{64}$/);
});

test("oauthClientCredentials never puts the token endpoint's body into its error and survives a bad expires_in", async () => {
  const config = { clientId: "app", clientSecret: "s3cret", tokenUrl: "https://auth.test/token" };
  const refused = await testMiddleware(oauthClientCredentials, { config, answers: [{ status: 200 }], sendAnswers: [{ status: 401, json: { error: "invalid_client", client_secret: "s3cret" } }] });
  assert.doesNotMatch(String(refused.error), /s3cret|invalid_client/);

  const missing = await testMiddleware(oauthClientCredentials, { config, answers: [{ status: 200 }], sendAnswers: [{ status: 200, json: { token_type: "Bearer" } }] });
  assert.match(String(missing.error), /the token response has no access_token/);

  for (const expiresIn of ["soon", -5, 1e12, "120"]) {
    const first = await testMiddleware(oauthClientCredentials, { config, answers: [{ status: 200 }], sendAnswers: [{ status: 200, json: { access_token: "t1", expires_in: expiresIn } }] });
    assert.equal(first.error, undefined, String(expiresIn));
    const later = await testMiddleware(oauthClientCredentials, { config, after: first, advanceMs: 60_000, answers: [{ status: 200 }], sendAnswers: [{ status: 200, json: { access_token: "t2" } }] });
    // "120" lives 90 s; the others fall back to an hour.
    assert.equal(later.requests[0]?.header("authorization"), "Bearer t1", String(expiresIn));
    const expired = await testMiddleware(oauthClientCredentials, { config, after: later, advanceMs: 3_600_000, answers: [{ status: 200 }], sendAnswers: [{ status: 200, json: { access_token: "t3" } }] });
    assert.equal(expired.requests[0]?.header("authorization"), "Bearer t3", String(expiresIn));
  }
});

test("oauthClientCredentials: concurrent calls fetch one token, and a 401 never evicts a fresher token", async () => {
  let now = 0;
  const clock: Clock = { now: () => now, sleep: async (ms) => { now += ms; await new Promise<void>((resolve) => setTimeout(() => resolve(), 1)); } };
  const state = createState(clock);
  let issued = 0;
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const seen: string[] = [];
  const ctx = {
    config: { clientId: "app", clientSecret: "s", tokenUrl: "https://auth.test/token" },
    operation: { name: "op", method: "GET", path: "/op" },
    sdk: { name: "", version: "", language: "typescript" },
    clock,
    state,
    emit: () => undefined,
    request: (method: string, url: string) => new HttpRequest(method, url),
    send: async () => {
      issued += 1;
      const name = `t${issued}`;
      await gate;
      return new HttpResponse(200, [], new TextEncoder().encode(JSON.stringify({ access_token: name, expires_in: 3600 })));
    },
  };
  // The API refuses t1 once (revoked), then accepts everything.
  let refusedOnce = false;
  const next = async (request: HttpRequest) => {
    const auth = request.header("authorization") ?? "";
    seen.push(auth);
    if (auth === "Bearer t1" && !refusedOnce) {
      refusedOnce = true;
      return new HttpResponse(401, [], new Uint8Array());
    }
    return new HttpResponse(200, [], new Uint8Array());
  };
  const call = () => (oauthClientCredentials.fn as unknown as (r: HttpRequest, n: typeof next, c: typeof ctx) => Promise<HttpResponse>)(new HttpRequest("GET", "https://api.test/op"), next, ctx);

  const calls = [call(), call(), call(), call()];
  await new Promise<void>((resolve) => setTimeout(() => resolve(), 5));
  release();
  const statuses = (await Promise.all(calls)).map((response) => response.status);

  assert.deepEqual(statuses, [200, 200, 200, 200]);
  assert.equal(issued, 2, "one token for the cold start, one after the 401");
  assert.equal(state.get("oauthClientCredentials.token"), "t2");
  assert.equal(state.get("oauthClientCredentials.lease"), undefined);
  assert.deepEqual(seen.filter((auth) => auth === "Bearer t2").length >= 1, true);
});

test("oauthRefreshToken trades the refresh token, keeps a rotated one and authenticates a public client with client_id", async () => {
  const config = { clientId: "app", refreshToken: "r1", tokenUrl: "https://auth.test/token" };
  const first = await testMiddleware(oauthRefreshToken, {
    config,
    answers: [{ status: 200 }],
    sendAnswers: [{ status: 200, json: { access_token: "a1", refresh_token: "r2", expires_in: 60 } }],
  });
  assert.equal((first.sent[0] as { body?: string } | undefined)?.body, "grant_type=refresh_token&refresh_token=r1&client_id=app");
  assert.equal(first.sent[0]?.header("authorization"), undefined);
  assert.equal(first.requests[0]?.header("authorization"), "Bearer a1");

  const rotated = await testMiddleware(oauthRefreshToken, { config, after: first, advanceMs: 31_000, answers: [{ status: 200 }], sendAnswers: [{ status: 200, json: { access_token: "a2" } }] });
  assert.equal((rotated.sent[0] as { body?: string } | undefined)?.body, "grant_type=refresh_token&refresh_token=r2&client_id=app");
  assert.equal(rotated.requests[0]?.header("authorization"), "Bearer a2");

  const confidential = await testMiddleware(oauthRefreshToken, {
    config: { ...config, clientSecret: "s" },
    answers: [{ status: 200 }],
    sendAnswers: [{ status: 400, json: { error: "invalid_grant", refresh_token: "r1" } }],
  });
  assert.equal(confidential.sent[0]?.header("authorization"), `Basic ${btoa("app:s")}`);
  assert.equal(String(confidential.error), "Error: oauthRefreshToken: the token endpoint answered 400");
});
