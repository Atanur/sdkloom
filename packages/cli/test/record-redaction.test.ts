// sdkloom record never saves a bearer token, cookie or obvious personal data unless the author opts in with --keep.
// The API here answers like an OAuth-protected account service: the middleware sends a bearer token that is not a
// config secret, and the body carries tokens and personal data.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/run.ts";
import { passedIn } from "./matrix.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const parent = mkdtempSync(join(REPO, ".tmp", "record-redaction-"));
after(() => rmSync(parent, { recursive: true, force: true }));

const BEARER = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjMifQ.c2lnbmF0dXJl";
const REFRESH = "rt-9f8e7d6c5b4a";
const EMAIL = "jane.doe@example.com";
const PHONE = "+90 555 123 45 67";
const SESSION = "sid=abc123def456";
const SCENARIO_ID = "0001-get-account-recorded";

const DEFINITION = [
  'import { get, middleware, model, sdk, t } from "@sdkloom/core";',
  'const Account = model("Account", { id: t.string(), email: t.string(), phone: t.optional(t.string()), access_token: t.string(), refresh_token: t.optional(t.string()), nickname: t.optional(t.string()), note: t.optional(t.string()), age: t.optional(t.int()) });',
  `const oauth = middleware("oauth", { config: {} }, async (req, next) => next(req.withHeader("authorization", "Bearer ${BEARER}").withHeader("cookie", "${SESSION}")));`,
  'export default sdk("Accounts", { servers: { production: "https://api.example.com/v1" }, use: [oauth], operations: { getAccount: get("/accounts/{id}", { path: { id: t.string() }, returns: Account }) } });',
  "",
].join("\n");

const ACCOUNT = { id: "a1", email: EMAIL, phone: PHONE, access_token: BEARER, refresh_token: REFRESH, nickname: "Janey", note: `write to ${EMAIL} with ${BEARER}`, age: 41 };

type Result = { code: number; out: string[]; err: string[] };
type Json = Record<string, any>;

interface Project {
  readonly seen: string[];
  sdkloom(...argv: string[]): Promise<Result>;
  record(...flags: string[]): Promise<Result>;
  scenario(): { text: string; json: Json };
  close(): Promise<void>;
}

async function project(name: string): Promise<Project> {
  const root = join(parent, name);
  mkdirSync(root, { recursive: true });
  const sdkloom = async (...argv: string[]): Promise<Result> => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await run(argv, { cwd: root, out: (line) => out.push(line), err: (line) => err.push(line) });
    return { code, out, err };
  };
  assert.equal((await sdkloom("init", "--empty")).code, 0);
  writeFileSync(join(root, "sdk", "index.ts"), DEFINITION);
  const seen: string[] = [];
  const api = createServer((request, response) => {
    seen.push(`${String(request.headers["authorization"])} | ${String(request.headers["cookie"])}`);
    request.on("data", () => undefined);
    request.on("end", () => {
      response.writeHead(200, { "content-type": "application/json", "x-request-id": "req_1", "set-cookie": "session=server-session-1; HttpOnly", "x-auth-token": "hdr-token-1" });
      response.end(JSON.stringify(ACCOUNT));
    });
  });
  await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", () => resolve()));
  const address = api.address();
  const base = `http://127.0.0.1:${typeof address === "object" && address !== null ? address.port : 0}/v1`;
  return {
    seen,
    sdkloom,
    record: (...flags) => sdkloom("record", "getAccount", "--args", '{"id":"a1"}', "--base-url", base, ...flags),
    scenario: () => {
      const text = readFileSync(join(root, "scenarios", `${SCENARIO_ID}.json`), "utf8");
      return { text, json: JSON.parse(text) as Json };
    },
    close: async () => {
      api.closeAllConnections();
      await new Promise<void>((resolve) => api.close(() => resolve()));
    },
  };
}

test("by default a recorded scenario holds no bearer token, cookie or personal data, and still replays", async () => {
  const p = await project("default");
  try {
    const recorded = await p.record();

    assert.equal(recorded.code, 0, recorded.err.join("\n"));
    assert.deepEqual(p.seen, [`Bearer ${BEARER} | ${SESSION}`], "the real call carried the token and the cookie");
    const { text, json } = p.scenario();
    for (const secret of [BEARER, REFRESH, EMAIL, PHONE, SESSION, "server-session-1", "hdr-token-1", "eyJhbGci"]) assert.ok(!text.includes(secret), `the scenario still holds ${secret}`);
    assert.deepEqual(json["expectRequest"].headers, { accept: "application/json" });
    assert.deepEqual(json["respond"].headers, { "x-request-id": "req_1" });
    assert.equal(json["respond"].json.id, "a1");
    assert.equal(json["respond"].json.age, 41);
    assert.equal(json["respond"].json.email, "redacted@example.com");
    assert.equal(json["respond"].json.access_token, "[redacted]");
    assert.equal(json["respond"].json.note, "write to redacted@example.com with [redacted]");
    assert.deepEqual(json["expect"].equals, json["respond"].json, "the expected result is redacted like the response");

    const output = recorded.out.join("\n");
    assert.match(output, /redacting before saving/);
    assert.match(output, /request headers: authorization, cookie/);
    assert.match(output, /response body: .*access_token/);
    assert.ok(output.indexOf("redacting before saving") < output.indexOf("recorded getAccount"), "the redaction notice comes before the file is reported");
    assert.match(output, /review the scenario before committing it/);
    assert.ok(!output.includes(BEARER) && !output.includes(EMAIL), "the output never repeats a redacted value");

    const replay = await p.sdkloom("test");
    assert.ok(passedIn(replay.out, SCENARIO_ID, "typescript"), replay.out.join("\n"));
  } finally {
    await p.close();
  }
});

test("--keep all saves tokens, cookies and personal data as they are, says so, and still replays", async () => {
  const p = await project("keep-all");
  try {
    const recorded = await p.record("--keep", "all");

    assert.equal(recorded.code, 0, recorded.err.join("\n"));
    const { text, json } = p.scenario();
    assert.equal(json["expectRequest"].headers["authorization"], `Bearer ${BEARER}`);
    assert.equal(json["expectRequest"].headers["cookie"], SESSION);
    assert.equal(json["respond"].json.access_token, BEARER);
    assert.equal(json["respond"].json.email, EMAIL);
    assert.ok(text.includes("Janey"));
    const output = recorded.out.join("\n");
    assert.match(output, /warning: --keep tokens, cookies, pii: .*saved as they are/);
    assert.doesNotMatch(output, /redacting before saving/);

    const replay = await p.sdkloom("test");
    assert.ok(passedIn(replay.out, SCENARIO_ID, "typescript"), replay.out.join("\n"));
  } finally {
    await p.close();
  }
});

test("--keep takes one category or one name, and --redact adds names", async () => {
  const p = await project("partial");
  try {
    const recorded = await p.record("--keep", "pii,authorization", "--redact", "nickname");

    assert.equal(recorded.code, 0, recorded.err.join("\n"));
    const { text, json } = p.scenario();
    assert.equal(json["expectRequest"].headers["authorization"], `Bearer ${BEARER}`);
    assert.equal(json["expectRequest"].headers["cookie"], undefined, "cookies were not kept");
    assert.equal(json["respond"].json.email, EMAIL);
    assert.equal(json["respond"].json.phone, PHONE);
    assert.equal(json["respond"].json.nickname, "[redacted]");
    assert.equal(json["respond"].json.access_token, "[redacted]", "tokens in the body were not kept");
    assert.ok(!text.includes(REFRESH) && !text.includes(SESSION));
    assert.match(recorded.out.join("\n"), /warning: --keep pii, authorization/);
  } finally {
    await p.close();
  }
});
