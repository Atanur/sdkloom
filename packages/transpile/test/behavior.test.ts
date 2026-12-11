// Differential test: each middleware runs as TypeScript, and transpiled as Python, Java, Go, Rust and C#, against the same
// script. Requests passed on, extra requests sent, events, the clock and the results must be identical in all six.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { Field } from "@sdkloom/ir";
import { HttpRequest, HttpResponse } from "../../../kits/typescript/src/http.ts";
import { createState } from "../../../kits/typescript/src/context.ts";
import { hmacSha256Base64, hmacSha256Hex, randomUUID } from "../../../kits/typescript/src/helpers.ts";
import { pythonName, transpileMiddleware } from "../src/index.ts";
import { STRING_SAMPLES } from "./samples/strings.ts";

/* eslint-disable @typescript-eslint/no-explicit-any -- middleware here is written exactly as an SDK author would */
type Fn = (req: any, next: any, ctx: any) => Promise<any>;

interface Answer {
  readonly status: number;
  readonly headers?: readonly [string, string][];
  readonly body?: string;
}

interface Sample {
  readonly name: string;
  readonly fn: Fn;
  readonly config: readonly Field[];
  readonly values: Readonly<Record<string, unknown>>;
  readonly runs: number;
  readonly advanceBetweenRuns: number;
  readonly answers: readonly Answer[];
  readonly sendAnswers: readonly Answer[];
}

const KIT = join(import.meta.dirname, "..", "..", "..", "kits");
const field = (name: string, kind: "secret" | "int" | "bool" | "string", optional = false): Field => ({ name, type: { kind: "primitive", name: kind }, optional, nullable: false });

const SAMPLES: readonly Sample[] = [
  {
    // OAuth 2.0 client credentials: a form-encoded token request with Basic authentication, the token kept in state.
    name: "clientCredentials",
    fn: async (req, next, ctx) => {
      let token = ctx.state.get("token");
      if (token === undefined) {
        const form = "grant_type=client_credentials&scope=" + encodeURIComponent(ctx.config.scope);
        const tokenRequest = ctx
          .request("POST", ctx.config.tokenUrl)
          .withHeader("authorization", `Basic ${btoa(ctx.config.clientId + ":" + ctx.config.clientSecret)}`)
          .withHeader("content-type", "application/x-www-form-urlencoded")
          .withBody(form);
        const answer = await ctx.send(tokenRequest);
        if (answer.status !== 200) throw new Error(`token request failed with ${answer.status}`);
        const granted = await answer.json();
        token = granted.access_token;
        ctx.state.set("token", token, { ttlMs: 60000 });
      }
      return next(req.withHeader("authorization", `Bearer ${token}`));
    },
    config: [field("clientId", "string"), field("clientSecret", "secret"), field("tokenUrl", "string"), field("scope", "string")],
    values: { clientId: "app-1", clientSecret: "s3cr3t", tokenUrl: "https://auth.example.com/token", scope: "read:pets write/äöü ~*()'!" },
    runs: 2,
    advanceBetweenRuns: 1000,
    answers: [{ status: 200 }],
    sendAnswers: [{ status: 200, headers: [["content-type", "application/json"]], body: '{"access_token":"tok-1","expires_in":3600}' }],
  },
  {
    // Single-flight token refresh (issue #24): a lease taken with setIfAbsent, released with deleteIf, a 401 that only
    // forgets the token it sent, an awaited send inside try, and expires_in text that is not a number (NaN fails both
    // comparisons, so the default lifetime is used).
    name: "stateLease",
    fn: async (req, next, ctx) => {
      const first = ctx.state.setIfAbsent("lease", "a", { ttlMs: 500 });
      const second = ctx.state.setIfAbsent("lease", "b");
      ctx.state.deleteIf("lease", "b");
      const kept = String(ctx.state.get("lease") ?? "none");
      ctx.state.deleteIf("lease", "a");
      const freed = ctx.state.setIfAbsent("lease", "c");
      ctx.state.deleteIf("lease", "c");
      let token = ctx.state.get("token");
      let failure = "";
      if (token === undefined) {
        try {
          const answer = await ctx.send(ctx.request("POST", "https://auth.example.com/token"));
          if (answer.status !== 200) throw new Error(`token endpoint answered ${answer.status}`);
          const granted = await answer.json();
          let lifetimeSeconds = Number(String(granted.expires_in ?? 3600));
          if (!(lifetimeSeconds >= 1 && lifetimeSeconds <= 31536000)) lifetimeSeconds = 3600;
          ctx.state.set("token", granted.access_token, { ttlMs: Math.max(1000, Math.floor(lifetimeSeconds * 1000)) });
          ctx.emit("lifetime", { lifetimeSeconds });
        } catch (error) {
          failure = (error as Error).message;
        }
        token = ctx.state.get("token");
      }
      ctx.emit("lease", { first, second, kept, freed, failure });
      const sent = String(token ?? "");
      const response = await next(req.withHeader("authorization", `Bearer ${sent}`));
      if (response.status === 401) ctx.state.deleteIf("token", sent);
      return response;
    },
    config: [],
    values: {},
    runs: 2,
    advanceBetweenRuns: 1000,
    answers: [{ status: 401 }, { status: 200 }],
    sendAnswers: [
      { status: 200, headers: [["content-type", "application/json"]], body: '{"access_token":"tok-1","expires_in":"soon"}' },
      { status: 500, body: "secret body" },
    ],
  },
  {
    name: "bearer",
    fn: async (req, next, ctx) => next(req.withHeader("authorization", `Bearer ${ctx.config.apiKey}`)),
    config: [field("apiKey", "secret")],
    values: { apiKey: "sk_ş" },
    runs: 1,
    advanceBetweenRuns: 0,
    answers: [{ status: 200 }],
    sendAnswers: [],
  },
  {
    // The helpers from @sdkloom/core: HMAC-SHA256 of the request body, a random UUID (only its shape is the same).
    name: "signing",
    fn: async (req, next, ctx) => {
      const withJson = req.withBody('{"amount":"10.00","note":"é ü"}');
      const signature = hmacSha256Hex(ctx.config.signingSecret, withJson.method + "\n" + withJson.text());
      // Random each time: compare that two differ (their format is checked in each kit's tests).
      const fresh = randomUUID() !== randomUUID();
      return next(withJson.withHeader("x-signature", signature).withHeader("x-signature-b64", hmacSha256Base64(ctx.config.signingSecret, withJson.text())).withHeader("x-fresh-id", String(fresh)));
    },
    config: [field("signingSecret", "secret")],
    values: { signingSecret: "ключ-s3cret" },
    runs: 1,
    advanceBetweenRuns: 0,
    answers: [{ status: 200 }],
    sendAnswers: [],
  },
  {
    name: "userAgent",
    fn: async (req, next, ctx) => next(req.withHeader("user-agent", `${ctx.sdk.name}-${ctx.sdk.language}/${ctx.sdk.version}`).withHeader("authorization", `Basic ${btoa("user:pässword")}`)),
    config: [],
    values: {},
    runs: 1,
    advanceBetweenRuns: 0,
    answers: [{ status: 200 }],
    sendAnswers: [],
  },
  {
    name: "retry",
    fn: async (req, next, ctx) => {
      const maxRetries = ctx.config.maxRetries ?? 2;
      let response = await next(req);
      for (let attempt = 1; attempt <= maxRetries && (response.status === 429 || response.status >= 500); attempt += 1) {
        await ctx.clock.sleep(100 * 2 ** (attempt - 1));
        ctx.emit("retry", { operation: ctx.operation.name, attempt, status: response.status });
        response = await next(req);
      }
      return response;
    },
    config: [field("maxRetries", "int", true)],
    values: {},
    runs: 1,
    advanceBetweenRuns: 0,
    answers: [{ status: 503 }, { status: 429 }, { status: 200 }],
    sendAnswers: [],
  },
  {
    name: "timing",
    fn: async (req, next, ctx) => {
      const start = ctx.clock.now();
      await ctx.clock.sleep(25);
      const response = await next(req);
      ctx.emit("http.request", { operation: ctx.operation.name, status: response.status, ms: ctx.clock.now() - start, seconds: (ctx.clock.now() - start) / 1000 });
      return response;
    },
    config: [],
    values: {},
    runs: 2,
    advanceBetweenRuns: 5,
    answers: [{ status: 204 }],
    sendAnswers: [],
  },
  {
    name: "tokenCache",
    fn: async (req, next, ctx) => {
      const cached = ctx.state.get("token");
      if (cached !== undefined) {
        ctx.emit("token", { cached: true });
        return await next(req.withHeader("authorization", `Bearer ${cached}`));
      }
      const answer = await ctx.send(ctx.request("POST", "https://auth.example.com/token"));
      const body = await answer.json();
      ctx.state.set("token", body.token, { ttlMs: Math.max(0, Math.floor(Number(String(body.expiresIn)) * 1000) - 5000) });
      ctx.emit("token", { cached: false, status: answer.status, header: answer.header("x-kind") });
      return await next(req.withHeader("authorization", `Bearer ${body.token}`));
    },
    config: [],
    values: {},
    runs: 3,
    advanceBetweenRuns: 30000,
    answers: [{ status: 200 }],
    sendAnswers: [
      { status: 200, headers: [["X-Kind", "fresh"]], body: '{"token":"t1","expiresIn":"40"}' },
      { status: 200, body: '{"token":"t2","expiresIn":60}' },
    ],
  },
  {
    name: "semantics",
    fn: async (req, next, ctx) => {
      const first = await next(req);
      const body = await first.json();
      let total = 0.0;
      let names = "";
      for (const item of body.items) {
        total = total + Number(String(item.size));
        names = names + item.name + ",";
      }
      let i = 0;
      while (i < 3) {
        i += 1;
        if (i === 2) {
          break;
        }
      }
      const ratio = total / 4;
      const parts = `${ratio}|${7 % -3}|${-7 % 3}|${Number("0x10")}|${2 ** -1}|${1e21}|${0.1 + 0.2}|${String(null)}|${Math.ceil(ratio)}|${i}|${Math.min(3, 1.5)}`;
      let message = "none";
      try {
        if (total > 1) {
          throw new Error("big " + total);
        }
      } catch (error) {
        message = (error as Error).message;
      }
      const kind = total > 5 ? "large" : total === 0 ? "empty" : "small";
      const strict = body.one === true ? "loose" : "strict";
      const infinite = `${1 / 0}|${-1 / 0}|${0 ** -1}`;
      const text = await first.text();
      ctx.emit("summary", {
        names,
        parts,
        message,
        kind,
        length: text === "" ? "empty" : "text",
        strict,
        infinite,
        missing: body.missing,
        flag: ctx.config.verbose ?? false,
        nested: { list: [1, "a", null], ok: !(total < 0) && (names !== "x" || false) },
      });
      return await next(req.withHeader("x-parts", parts).withoutHeader("x-remove").withUrl(req.url + "?n=" + total));
    },
    config: [field("verbose", "bool", true)],
    values: {},
    runs: 1,
    advanceBetweenRuns: 0,
    answers: [{ status: 200, body: '{"one":1,"items":[{"name":"a","size":"1.5"},{"name":"b","size":2}]}' }, { status: 201 }],
    sendAnswers: [],
  },
  {
    // JSON.parse: JSON text from a state value (or a header, or a body) read like a json() result.
    name: "parsesJson",
    fn: async (req, next, ctx) => {
      if (ctx.state.get("meta") === undefined) ctx.state.set("meta", '{"count": 2, "name": "\u00fcber", "tags": ["a", "b"], "nested": {"ok": true}, "none": null}');
      const meta = JSON.parse(String(ctx.state.get("meta")));
      let tags = "";
      for (const tag of meta.tags) tags += String(tag);
      const count = Number(meta.count) + 1;
      let broken = "no";
      try {
        JSON.parse("{not json");
      } catch (error) {
        broken = "yes";
      }
      ctx.emit("meta", { count, name: meta.name, tags, ok: meta.nested.ok === true, missing: meta.missing === undefined, broken });
      return next(req.withHeader("x-count", String(count)));
    },
    config: [],
    values: {},
    runs: 1,
    advanceBetweenRuns: 0,
    answers: [{ status: 200 }],
    sendAnswers: [],
  },
  // String and array methods (SL-T014 to SL-T016) on hostile text, and a request signature built from them.
  ...STRING_SAMPLES.map((sample) => ({ name: sample.name, fn: sample.fn, config: sample.config, values: sample.values, runs: 1, advanceBetweenRuns: 0, answers: [{ status: 200 }], sendAnswers: [] })),
];

interface Observed {
  readonly results: readonly unknown[];
  readonly sent: readonly unknown[];
  readonly sends: readonly unknown[];
  readonly events: readonly unknown[];
  readonly now: number;
}

const INITIAL = { method: "GET", url: "https://api.example.com/v1/things/1", headers: [["accept", "application/json"], ["x-remove", "1"]] as [string, string][] };

function view(request: HttpRequest): unknown {
  return { method: request.method, url: request.url, headers: request.headers.map(([name, value]) => [name, value]), body: request.body instanceof Uint8Array ? new TextDecoder().decode(request.body) : "" };
}

function answer(list: readonly Answer[], index: number): HttpResponse {
  const chosen = list[Math.min(index, list.length - 1)] ?? { status: 500 };
  return new HttpResponse(chosen.status, chosen.headers ?? [], new TextEncoder().encode(chosen.body ?? ""));
}

async function runTypeScript(sample: Sample): Promise<Observed> {
  let now = 0;
  const clock = { now: () => now, sleep: async (ms: number) => void (now += ms) };
  const state = createState(clock);
  const events: unknown[] = [];
  const sent: unknown[] = [];
  const sends: unknown[] = [];
  const results: unknown[] = [];
  let nextIndex = 0;
  let sendIndex = 0;
  const ctx = {
    config: sample.values,
    operation: { name: "getThing", method: "GET", path: "/things/{id}" },
    sdk: { name: "acme", version: "1.0.0", language: "same" },
    clock,
    state,
    emit: (name: string, fields: unknown) => events.push([name, fields]),
    request: (method: string, url: string) => new HttpRequest(method, url),
    send: async (request: HttpRequest) => {
      sends.push(view(request));
      return answer(sample.sendAnswers, sendIndex++);
    },
  };
  const next = async (request: HttpRequest) => {
    sent.push(view(request));
    return answer(sample.answers, nextIndex++);
  };
  for (let run = 0; run < sample.runs; run += 1) {
    if (run > 0) now += sample.advanceBetweenRuns;
    try {
      results.push((await sample.fn(new HttpRequest(INITIAL.method, INITIAL.url, INITIAL.headers), next, ctx)).status);
    } catch (error: unknown) {
      results.push(`error: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  // The subset treats undefined and null as one value (SL-T006); Python and Java only have null.
  return JSON.parse(JSON.stringify({ results, sent, sends, events, now }, (_key, value: unknown) => (value === undefined ? null : value))) as Observed;
}

const root = mkdtempSync(join(tmpdir(), "sdkloom-transpile-"));
after(() => rmSync(root, { recursive: true, force: true }));

const plan = (sample: Sample): string =>
  JSON.stringify({ name: sample.name, values: sample.values, runs: sample.runs, advance: sample.advanceBetweenRuns, answers: sample.answers, sendAnswers: sample.sendAnswers, initial: INITIAL });

function pythonProgram(): string {
  const functions = SAMPLES.map((sample) => transpileMiddleware({ name: sample.name, source: sample.fn.toString(), config: sample.config }, "python", { configKey: pythonName })).join("\n\n");
  return [
    "import json, math, random, sys",
    `sys.path.insert(0, ${JSON.stringify(join(KIT, "python", "src"))})`,
    "from sdkloom_runtime.context import Context, OperationInfo, SdkInfo, State",
    "from sdkloom_runtime.http import HttpRequest, HttpResponse",
    "from sdkloom_runtime.compat import json_loads",
    "from sdkloom_runtime.lang import js_btoa, js_div, js_encode_uri_component, js_get, js_hmac_sha256_base64, js_hmac_sha256_hex, js_index_of, js_len, js_message, js_mod, js_number, js_pow, js_random_uuid, js_same, js_slice, js_sort_numbers, js_sort_strings, js_str, js_trim",
    "from sdkloom_runtime.testing import FakeClock",
    "",
    functions,
    "",
    "def view(request):",
    "    return {'method': request.method, 'url': request.url, 'headers': [list(item) for item in request.headers], 'body': (request.body or b'').decode('utf-8')}",
    "",
    "def answer(items, index):",
    "    chosen = items[min(index, len(items) - 1)]",
    "    return HttpResponse(chosen['status'], tuple(tuple(item) for item in chosen.get('headers', [])), chosen.get('body', '').encode('utf-8'))",
    "",
    "plan = json.load(sys.stdin)",
    "clock = FakeClock()",
    "state = State(clock)",
    "events, sent, sends, results = [], [], [], []",
    "counters = {'next': 0, 'send': 0}",
    "def call_next(request):",
    "    sent.append(view(request))",
    "    counters['next'] += 1",
    "    return answer(plan['answers'], counters['next'] - 1)",
    "def send(request):",
    "    sends.append(view(request))",
    "    counters['send'] += 1",
    "    return answer(plan['sendAnswers'], counters['send'] - 1)",
    "config = {}",
    "for key, value in plan['values'].items():",
    "    config[__import__('re').sub(r'([a-z0-9])([A-Z])', r'\\1_\\2', key).lower()] = value",
    "middleware = globals()[__import__('re').sub(r'([a-z0-9])([A-Z])', r'\\1_\\2', plan['name']).lower()]",
    "for field in ['max_retries', 'verbose', 'api_key']:",
    "    config.setdefault(field, None)",
    "ctx = Context(config, OperationInfo('getThing', 'GET', '/things/{id}'), clock, state, lambda name, fields: events.append([name, fields]), send, SdkInfo('acme', '1.0.0', 'same'))",
    "for run in range(plan['runs']):",
    "    if run > 0:",
    "        clock.advance(plan['advance'])",
    "    initial = plan['initial']",
    "    request = HttpRequest(initial['method'], initial['url'], tuple(tuple(item) for item in initial['headers']))",
    "    try:",
    "        results.append(middleware(request, call_next, ctx).status)",
    "    except Exception as error:",
    "        results.append('error: ' + str(error))",
    "print(json.dumps({'results': results, 'sent': sent, 'sends': sends, 'events': events, 'now': clock.now()}))",
  ].join("\n");
}

function javaProgram(): string {
  const methods = SAMPLES.map((sample) => transpileMiddleware({ name: sample.name, source: sample.fn.toString(), config: sample.config }, "java"))
    .join("\n")
    .split("\n")
    .map((line) => (line === "" ? "" : `    ${line}`))
    .join("\n");
  const ints = SAMPLES.flatMap((sample) => sample.config.filter((item) => item.type.kind === "primitive" && item.type.name === "int").map((item) => item.name));
  return `package dev.sdkloom.runtime;

import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

public final class Driver {
${methods}

    private static Object view(HttpRequest request) {
        List<Object> headers = new ArrayList<>();
        request.headers().forEach((header) -> headers.add(Js.list(header.getKey(), header.getValue())));
        return Js.map("method", request.method(), "url", request.url(), "headers", headers, "body", request.body() == null ? "" : new String(request.body(), java.nio.charset.StandardCharsets.UTF_8));
    }

    @SuppressWarnings("unchecked")
    private static HttpResponse answer(Object items, int index) {
        List<Object> list = (List<Object>) items;
        Map<String, Object> chosen = (Map<String, Object>) list.get(Math.min(index, list.size() - 1));
        List<Map.Entry<String, String>> headers = new ArrayList<>();
        if (chosen.get("headers") != null) {
            for (Object pair : (List<Object>) chosen.get("headers")) {
                headers.add(Map.entry((String) ((List<Object>) pair).get(0), (String) ((List<Object>) pair).get(1)));
            }
        }
        String body = chosen.get("body") == null ? "" : (String) chosen.get("body");
        return new HttpResponse(((BigDecimal) chosen.get("status")).intValue(), headers, body.getBytes(StandardCharsets.UTF_8));
    }

    private static HttpResponse dispatch(String name, HttpRequest req, Next next, Context ctx) {
        switch (name) {
${SAMPLES.map((sample) => `            case ${JSON.stringify(sample.name)}: return ${sample.name}(req, next, ctx);`).join("\n")}
            default: throw new IllegalArgumentException(name);
        }
    }

    @SuppressWarnings("unchecked")
    public static void main(String[] args) throws Exception {
        Map<String, Object> plan = (Map<String, Object>) Json.parse(new String(System.in.readAllBytes(), StandardCharsets.UTF_8));
        FakeClock clock = new FakeClock();
        State state = new State(clock);
        List<Object> events = new ArrayList<>();
        List<Object> sent = new ArrayList<>();
        List<Object> sends = new ArrayList<>();
        List<Object> results = new ArrayList<>();
        int[] counters = {0, 0};
        Next next = (request) -> { sent.add(view(request)); return answer(plan.get("answers"), counters[0]++); };
        Next send = (request) -> { sends.add(view(request)); return answer(plan.get("sendAnswers"), counters[1]++); };
        Map<String, Object> config = new java.util.LinkedHashMap<>((Map<String, Object>) plan.get("values"));
        for (String name : List.of(${ints.map((name) => JSON.stringify(name)).join(", ")})) {
            if (config.get(name) != null) config.put(name, ((BigDecimal) config.get(name)).longValueExact());
        }
        Context ctx = new Context(config, new OperationInfo("getThing", "GET", "/things/{id}"), clock, state, new Emitter(List.of((name, fields) -> events.add(Js.list(name, fields)))), send, new SdkInfo("acme", "1.0.0", "same"));
        Map<String, Object> initial = (Map<String, Object>) plan.get("initial");
        List<Map.Entry<String, String>> headers = new ArrayList<>();
        for (Object pair : (List<Object>) initial.get("headers")) {
            headers.add(Map.entry((String) ((List<Object>) pair).get(0), (String) ((List<Object>) pair).get(1)));
        }
        int runs = ((BigDecimal) plan.get("runs")).intValue();
        for (int run = 0; run < runs; run++) {
            if (run > 0) clock.advance(((BigDecimal) plan.get("advance")).longValue());
            try {
                results.add(dispatch((String) plan.get("name"), new HttpRequest((String) initial.get("method"), (String) initial.get("url"), headers, null), next, ctx).status());
            } catch (RuntimeException error) {
                results.add("error: " + error.getMessage());
            }
        }
        System.out.println(Json.write(Js.map("results", results, "sent", sent, "sends", sends, "events", events, "now", clock.now())));
    }
}
`;
}

function goProgram(): string {
  const functions = SAMPLES.map((sample) => transpileMiddleware({ name: sample.name, source: sample.fn.toString(), config: sample.config }, "go")).join("\n");
  const ints = SAMPLES.flatMap((sample) => sample.config.filter((item) => item.type.kind === "primitive" && item.type.name === "int").map((item) => item.name));
  return `package main

import (
	"context"
	"encoding/json"
	"math"
	"math/rand"
	"os"

	"driver/sdkruntime"
)

var _, _ = math.Abs, rand.Float64

${functions}

func view(request sdkruntime.Request) any {
	headers := []any{}
	for _, header := range request.Headers {
		headers = append(headers, []any{header.Name, header.Value})
	}
	return map[string]any{"method": request.Method, "url": request.URL, "headers": headers, "body": string(request.Body)}
}

func answer(items []any, index int) sdkruntime.Response {
	if index >= len(items) {
		index = len(items) - 1
	}
	chosen := items[index].(map[string]any)
	var headers []sdkruntime.Header
	if list, ok := chosen["headers"].([]any); ok {
		for _, pair := range list {
			headers = append(headers, sdkruntime.Header{Name: pair.([]any)[0].(string), Value: pair.([]any)[1].(string)})
		}
	}
	body, _ := chosen["body"].(string)
	return sdkruntime.Response{Status: int(sdkruntime.ToInt64(chosen["status"])), Headers: headers, Body: []byte(body)}
}

var middleware = map[string]sdkruntime.Middleware{
${SAMPLES.map((sample) => `\t${JSON.stringify(sample.name)}: ${sample.name},`).join("\n")}
}

func main() {
	var raw any
	decoder := json.NewDecoder(os.Stdin)
	decoder.UseNumber()
	if err := decoder.Decode(&raw); err != nil {
		panic(err)
	}
	plan := raw.(map[string]any)
	clock := sdkruntime.NewFakeClock(0)
	state := sdkruntime.NewState(clock)
	events, sent, sends, results := []any{}, []any{}, []any{}, []any{}
	nextIndex, sendIndex := 0, 0
	next := func(request sdkruntime.Request) (sdkruntime.Response, error) {
		sent = append(sent, view(request))
		nextIndex++
		return answer(plan["answers"].([]any), nextIndex-1), nil
	}
	send := func(request sdkruntime.Request) (sdkruntime.Response, error) {
		sends = append(sends, view(request))
		sendIndex++
		return answer(plan["sendAnswers"].([]any), sendIndex-1), nil
	}
	config := map[string]any{}
	for key, value := range plan["values"].(map[string]any) {
		config[key] = value
	}
	for _, name := range []string{${ints.map((name) => JSON.stringify(name)).join(", ")}} {
		if config[name] != nil {
			config[name] = sdkruntime.ToInt64(config[name])
		}
	}
	emit := func(name string, fields map[string]any) { events = append(events, []any{name, fields}) }
	ctx := sdkruntime.NewContext(context.Background(), config, sdkruntime.OperationInfo{Name: "getThing", Method: "GET", Path: "/things/{id}"}, clock, state, sdkruntime.SdkInfo{Name: "acme", Version: "1.0.0", Language: "same"}, emit, send)
	initial := plan["initial"].(map[string]any)
	var headers []sdkruntime.Header
	for _, pair := range initial["headers"].([]any) {
		headers = append(headers, sdkruntime.Header{Name: pair.([]any)[0].(string), Value: pair.([]any)[1].(string)})
	}
	runs := int(sdkruntime.ToInt64(plan["runs"]))
	for run := 0; run < runs; run++ {
		if run > 0 {
			clock.Advance(sdkruntime.ToInt64(plan["advance"]))
		}
		request := sdkruntime.Request{Method: initial["method"].(string), URL: initial["url"].(string), Headers: headers}
		response, err := middleware[plan["name"].(string)](request, next, ctx)
		if err != nil {
			results = append(results, "error: "+err.Error())
		} else {
			results = append(results, int64(response.Status))
		}
	}
	encoded, err := sdkruntime.EncodeJSON(map[string]any{"results": results, "sent": sent, "sends": sends, "events": events, "now": clock.Now()})
	if err != nil {
		panic(err)
	}
	os.Stdout.Write(encoded)
}
`;
}

function rustProgram(): string {
  const functions = SAMPLES.map((sample) => transpileMiddleware({ name: sample.name, source: sample.fn.toString(), config: sample.config }, "rust")).join("\n");
  const ints = SAMPLES.flatMap((sample) => sample.config.filter((item) => item.type.kind === "primitive" && item.type.name === "int").map((item) => item.name));
  return `#[allow(dead_code, unused_imports)]
mod runtime;

use runtime::lang::*;
use runtime::{Context, Error, FakeClock, Json, Next, OperationInfo, Request, Response, SdkInfo, State};
use std::io::Read;
use std::sync::{Arc, Mutex};

${functions}

fn view(request: &Request) -> Json {
    let headers = request.headers.iter().map(|(name, value)| Json::Array(vec![Json::str(name), Json::str(value)])).collect();
    let body = request.body.as_ref().map(|bytes| String::from_utf8_lossy(bytes).into_owned()).unwrap_or_default();
    Json::object(vec![("method", Json::str(&request.method)), ("url", Json::str(&request.url)), ("headers", Json::Array(headers)), ("body", Json::String(body))])
}

fn answer(items: &Json, index: usize) -> Response {
    let list = match items { Json::Array(list) => list.clone(), _ => vec![] };
    let chosen = &list[index.min(list.len() - 1)];
    let headers = match chosen.get("headers") {
        Some(Json::Array(pairs)) => pairs.iter().map(|pair| match pair { Json::Array(p) => (p[0].as_str().unwrap().to_string(), p[1].as_str().unwrap().to_string()), _ => panic!() }).collect(),
        _ => vec![],
    };
    let body = chosen.get("body").and_then(|b| b.as_str().map(str::to_string)).unwrap_or_default();
    Response::new(chosen.get("status").unwrap().as_i64().unwrap() as u16, headers, body.into_bytes())
}

fn dispatch(name: &str) -> fn(Request, Next, &Context) -> Result<Response, Error> {
    match name {
${SAMPLES.map((sample) => `        ${JSON.stringify(sample.name)} => ${sample.name},`).join("\n")}
        _ => panic!("unknown middleware"),
    }
}

fn main() {
    let mut input = String::new();
    std::io::stdin().read_to_string(&mut input).unwrap();
    let plan = Json::parse(&input).unwrap();
    let clock = FakeClock::new(0);
    let state = Arc::new(State::new(clock.clone()));
    let events = Arc::new(Mutex::new(Vec::new()));
    let sent = Arc::new(Mutex::new(Vec::new()));
    let sends = Arc::new(Mutex::new(Vec::new()));
    let mut results = Vec::new();
    let next_index = Mutex::new(0usize);
    let send_index = Arc::new(Mutex::new(0usize));
    let answers = plan.get("answers").unwrap().clone();
    let send_answers = plan.get("sendAnswers").unwrap().clone();
    let mut config: Vec<(String, Json)> = match plan.get("values") { Some(Json::Object(fields)) => fields.clone(), _ => vec![] };
    for name in [${ints.map((name) => JSON.stringify(name)).join(", ")}] {
        for entry in config.iter_mut() {
            if entry.0 == name && !entry.1.is_null() { entry.1 = Json::int(entry.1.as_i64().unwrap()); }
        }
    }
    let log = events.clone();
    let listener: runtime::EventListener = Arc::new(move |name: &str, fields: &Json| log.lock().unwrap().push(Json::Array(vec![Json::str(name), fields.clone()])));
    let (sends_log, index) = (sends.clone(), send_index.clone());
    let send: runtime::context::SendFn = Arc::new(move |request: Request| {
        sends_log.lock().unwrap().push(view(&request));
        let mut i = index.lock().unwrap();
        *i += 1;
        Ok(answer(&send_answers, *i - 1))
    });
    let ctx = Context { config, operation: OperationInfo { name: "getThing".into(), method: "GET".into(), path: "/things/{id}".into() }, clock: clock.clone(), state, sdk: SdkInfo { name: "acme".into(), version: "1.0.0".into(), language: "same".into() }, listeners: vec![listener], send, timeout_ms: None };
    let next = |request: Request| -> Result<Response, Error> {
        sent.lock().unwrap().push(view(&request));
        let mut i = next_index.lock().unwrap();
        *i += 1;
        Ok(answer(&answers, *i - 1))
    };
    let initial = plan.get("initial").unwrap();
    let headers: Vec<(String, String)> = match initial.get("headers") { Some(Json::Array(pairs)) => pairs.iter().map(|pair| match pair { Json::Array(p) => (p[0].as_str().unwrap().to_string(), p[1].as_str().unwrap().to_string()), _ => panic!() }).collect(), _ => vec![] };
    let middleware = dispatch(plan.get("name").unwrap().as_str().unwrap());
    let runs = plan.get("runs").unwrap().as_i64().unwrap();
    for run in 0..runs {
        if run > 0 { clock.advance(plan.get("advance").unwrap().as_i64().unwrap()); }
        let request = Request { method: initial.get("method").unwrap().as_str().unwrap().into(), url: initial.get("url").unwrap().as_str().unwrap().into(), headers: headers.clone(), body: None, stream: None };
        match middleware(request, &next, &ctx) {
            Ok(response) => results.push(Json::int(i64::from(response.status))),
            Err(error) => results.push(Json::String(format!("error: {}", error))),
        }
    }
    let now = runtime::Clock::now(clock.as_ref());
    let output = Json::object(vec![("results", Json::Array(results)), ("sent", Json::Array(sent.lock().unwrap().clone())), ("sends", Json::Array(sends.lock().unwrap().clone())), ("events", Json::Array(events.lock().unwrap().clone())), ("now", Json::int(now))]);
    print!("{}", output.to_json_string());
}
`;
}

function csharpProgram(): string {
  const functions = SAMPLES.map((sample) => transpileMiddleware({ name: sample.name, source: sample.fn.toString(), config: sample.config }, "csharp"))
    .join("\n")
    .split("\n")
    .map((line) => (line === "" ? line : `        ${line}`))
    .join("\n");
  const ints = SAMPLES.flatMap((sample) => sample.config.filter((item) => item.type.kind === "primitive" && item.type.name === "int").map((item) => item.name));
  return `#pragma warning disable CS0162, CS0168, CS0219, CS1998
using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Sdkloom.Runtime;

namespace Driver
{
    public static class Middlewares
    {
${functions}
    }

    public static class Program
    {
        private static Json View(HttpRequest request) =>
            Json.Object(("method", request.Method), ("url", request.Url), ("headers", Json.Array(request.Headers.Select(header => Json.Array(header.Key, header.Value)))), ("body", request.Text()));

        private static HttpResponse Answer(Json items, int index)
        {
            var chosen = items.Items[Math.Min(index, items.Items.Count - 1)];
            var headers = (chosen.Get("headers") ?? Json.Array()).Items.Select(pair => new KeyValuePair<string, string>(pair.Items[0].AsString()!, pair.Items[1].AsString()!)).ToArray();
            return new HttpResponse((int)chosen.Get("status")!.AsLong()!.Value, headers, System.Text.Encoding.UTF8.GetBytes(chosen.Get("body")?.AsString() ?? ""));
        }

        private static readonly Dictionary<string, Middleware> Dispatch = new Dictionary<string, Middleware>
        {
${SAMPLES.map((sample) => `            [${JSON.stringify(sample.name)}] = Middlewares.${sample.name},`).join("\n")}
        };

        public static async Task Main()
        {
            var plan = Json.Parse(Console.In.ReadToEnd());
            var clock = new FakeClock();
            var events = new List<Json>();
            var sent = new List<Json>();
            var sends = new List<Json>();
            var results = new List<Json>();
            var ints = new HashSet<string> { ${ints.map((name) => JSON.stringify(name)).join(", ")} };
            var config = plan.Get("values")!.Fields.Select(field => ints.Contains(field.Key) && !field.Value.IsNull ? new KeyValuePair<string, Json>(field.Key, Json.Int(field.Value.AsLong()!.Value)) : field).ToArray();
            var answers = plan.Get("answers")!;
            var sendAnswers = plan.Get("sendAnswers")!;
            var nextIndex = 0;
            var sendIndex = 0;
            EventListener listener = (name, fields) => events.Add(Json.Array(name, fields));
            Func<HttpRequest, Task<HttpResponse>> send = request =>
            {
                sends.Add(View(request));
                return Task.FromResult(Answer(sendAnswers, sendIndex++));
            };
            var ctx = new Context(config, new OperationInfo("getThing", "GET", "/things/{id}"), clock, new State(clock), new SdkInfo("acme", "1.0.0", "same"), new EventListener[] { listener }, send, CancellationToken.None);
            Next next = request =>
            {
                sent.Add(View(request));
                return Task.FromResult(Answer(answers, nextIndex++));
            };
            var initial = plan.Get("initial")!;
            var headers = (initial.Get("headers") ?? Json.Array()).Items.Select(pair => new KeyValuePair<string, string>(pair.Items[0].AsString()!, pair.Items[1].AsString()!)).ToArray();
            var middleware = Dispatch[plan.Get("name")!.AsString()!];
            var runs = plan.Get("runs")!.AsLong()!.Value;
            for (var run = 0; run < runs; run++)
            {
                if (run > 0)
                {
                    clock.Advance(plan.Get("advance")!.AsLong()!.Value);
                }

                try
                {
                    var response = await middleware(new HttpRequest(initial.Get("method")!.AsString()!, initial.Get("url")!.AsString()!, headers), next, ctx);
                    results.Add(Json.Int(response.Status));
                }
                catch (Exception error)
                {
                    results.Add(Json.Str("error: " + error.Message));
                }
            }

            Console.Out.Write(Json.Object(("results", Json.Array(results)), ("sent", Json.Array(sent)), ("sends", Json.Array(sends)), ("events", Json.Array(events)), ("now", Json.Int(clock.Now()))).ToJsonString());
        }
    }
}
`;
}

function listJava(dir: string): string[] {
  return readdirSync(dir, { recursive: true }).filter((path) => path.endsWith(".java")).map((path) => join(dir, path));
}

const GO = (process.env["SDKLOOM_GO"] ?? "go").split(" ");
const CARGO = (process.env["SDKLOOM_CARGO"] ?? "cargo").split(" ");
const DOTNET = (process.env["SDKLOOM_DOTNET"] ?? (existsSync(join(homedir(), ".dotnet", "dotnet")) ? join(homedir(), ".dotnet", "dotnet") : "dotnet")).split(" ");

test("transpiled middleware behaves exactly like the TypeScript source in Python, Java, Go, Rust and C#", async () => {
  writeFileSync(join(root, "driver.py"), pythonProgram());
  writeFileSync(join(root, "Driver.java"), javaProgram());
  const classes = join(root, "classes");
  const compiled = spawnSync("javac", ["--release", "11", "-Xlint:all", "-Werror", "-encoding", "UTF-8", "-d", classes, ...listJava(join(KIT, "java", "src")), join(root, "Driver.java")], {
    encoding: "utf8",
  });
  assert.equal(compiled.status, 0, `${compiled.stdout}${compiled.stderr}\n${javaProgram()}`);
  const goDir = join(root, "go");
  mkdirSync(join(goDir, "sdkruntime"), { recursive: true });
  readdirSync(join(KIT, "go", "src", "sdkruntime")).forEach((file) => copyFileSync(join(KIT, "go", "src", "sdkruntime", file), join(goDir, "sdkruntime", file)));
  writeFileSync(join(goDir, "go.mod"), "module driver\n\ngo 1.18\n");
  writeFileSync(join(goDir, "main.go"), goProgram());
  const env = { ...process.env, GOTOOLCHAIN: "local", GOFLAGS: "-mod=mod" };
  const built = spawnSync(GO[0] ?? "go", [...GO.slice(1), "build", "-o", join(goDir, "driver"), "."], { cwd: goDir, encoding: "utf8", env });
  assert.equal(built.status, 0, `${built.stdout}${built.stderr}\n${goProgram()}`);
  const rustDir = join(root, "rust");
  mkdirSync(join(rustDir, "src", "runtime"), { recursive: true });
  readdirSync(join(KIT, "rust", "src", "runtime")).forEach((file) => copyFileSync(join(KIT, "rust", "src", "runtime", file), join(rustDir, "src", "runtime", file)));
  writeFileSync(join(rustDir, "Cargo.toml"), '[package]\nname = "driver"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\n');
  writeFileSync(join(rustDir, "src", "main.rs"), rustProgram());
  const cargo = spawnSync(CARGO[0] ?? "cargo", [...CARGO.slice(1), "build", "--offline", "--quiet"], { cwd: rustDir, encoding: "utf8" });
  assert.equal(cargo.status, 0, `${cargo.stdout}${cargo.stderr}\n${rustProgram()}`);
  const csharpDir = join(root, "csharp");
  mkdirSync(csharpDir, { recursive: true });
  writeFileSync(
    join(csharpDir, "Driver.csproj"),
    `<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net8.0</TargetFramework><LangVersion>8.0</LangVersion><Nullable>enable</Nullable><TreatWarningsAsErrors>true</TreatWarningsAsErrors><EnableDefaultCompileItems>false</EnableDefaultCompileItems></PropertyGroup>\n  <ItemGroup><Compile Include="${join(KIT, "csharp", "src", "Runtime")}/*.cs" /><Compile Include="Driver.cs" /></ItemGroup>\n</Project>\n`,
  );
  writeFileSync(join(csharpDir, "global.json"), '{"sdk":{"version":"8.0.100","rollForward":"latestMajor"}}');
  writeFileSync(join(csharpDir, "nuget.config"), '<?xml version="1.0" encoding="utf-8"?><configuration><packageSources><clear /></packageSources></configuration>');
  writeFileSync(join(csharpDir, "Driver.cs"), csharpProgram());
  const dotnetEnv = { ...process.env, DOTNET_NOLOGO: "1", DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_SKIP_FIRST_TIME_EXPERIENCE: "1" };
  const dotnet = spawnSync(DOTNET[0] ?? "dotnet", [...DOTNET.slice(1), "build", "-o", join(csharpDir, "out"), "-v", "q", "-nologo"], { cwd: csharpDir, encoding: "utf8", env: dotnetEnv });
  assert.equal(dotnet.status, 0, `${dotnet.stdout}${dotnet.stderr}\n${csharpProgram()}`);

  for (const sample of SAMPLES) {
    const expected = await runTypeScript(sample);
    const python = spawnSync("python3", ["-I", join(root, "driver.py")], { encoding: "utf8", input: plan(sample) });
    assert.equal(python.status, 0, `${sample.name} (python): ${python.stderr}`);
    assert.deepEqual(JSON.parse(python.stdout), expected, `${sample.name} differs in Python`);
    const java = spawnSync("java", ["-cp", classes, "dev.sdkloom.runtime.Driver"], { encoding: "utf8", input: plan(sample) });
    assert.equal(java.status, 0, `${sample.name} (java): ${java.stderr}`);
    assert.deepEqual(JSON.parse(java.stdout), expected, `${sample.name} differs in Java`);
    const go = spawnSync(join(goDir, "driver"), [], { encoding: "utf8", input: plan(sample) });
    assert.equal(go.status, 0, `${sample.name} (go): ${go.stderr}`);
    assert.deepEqual(JSON.parse(go.stdout), expected, `${sample.name} differs in Go`);
    const rust = spawnSync(join(rustDir, "target", "debug", "driver"), [], { encoding: "utf8", input: plan(sample) });
    assert.equal(rust.status, 0, `${sample.name} (rust): ${rust.stderr}`);
    assert.deepEqual(JSON.parse(rust.stdout), expected, `${sample.name} differs in Rust`);
    const csharp = spawnSync(DOTNET[0] ?? "dotnet", [...DOTNET.slice(1), join(csharpDir, "out", "Driver.dll")], { encoding: "utf8", input: plan(sample), env: dotnetEnv });
    assert.equal(csharp.status, 0, `${sample.name} (csharp): ${csharp.stderr}`);
    assert.deepEqual(JSON.parse(csharp.stdout), expected, `${sample.name} differs in C#`);
  }
});
