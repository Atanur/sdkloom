// The redaction rules behind `sdkloom record`: what is removed by default, and what --keep and --redact change.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createReport, describeKept, keepsHeader, parsePolicy, redactJson, redactQuery, REDACTED, REDACTED_EMAIL } from "../src/commands/record-redact.ts";

const JWT = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjMifQ.c2lnbmF0dXJl";
const DEFAULT = parsePolicy(undefined, undefined);
const never = (): boolean => false;

function redact(value: unknown, policy = DEFAULT): { value: unknown; lines: string[] } {
  const report = createReport();
  return { value: redactJson(value, policy, "response body", report), lines: report.lines() };
}

test("OAuth token fields are redacted whatever their spelling", () => {
  const { value, lines } = redact({ access_token: JWT, refreshToken: "r-1", "Id-Token": "i-1", token_type: "Bearer", expires_in: 3600, client_secret: "s" });

  assert.deepEqual(value, { access_token: REDACTED, refreshToken: REDACTED, "Id-Token": REDACTED, token_type: REDACTED, expires_in: 3600, client_secret: REDACTED });
  assert.deepEqual(lines, ["response body: access_token, refreshToken, Id-Token, token_type, client_secret"]);
});

test("personal data fields are redacted and an email keeps the shape of an email", () => {
  const { value } = redact({ email: "jane@example.com", phone_number: "+90 555 000 00 00", firstName: "Jane", address: { street: "1 Main St", city: "Springfield", floor: 3 }, name: "Rex" });

  assert.deepEqual(value, { email: REDACTED_EMAIL, phone_number: REDACTED, firstName: REDACTED, address: { street: REDACTED, city: REDACTED, floor: 3 }, name: "Rex" });
});

test("token-, email- and id-shaped values are redacted under any field name", () => {
  const { value } = redact({ note: `call jane.doe@example.com, token ${JWT}, header Bearer abc.DEF-123`, list: ["sk_live_abcdefgh1234", "ghp_abcdefghijklmnopqrstuvwx", "123-45-6789", "plain"] });

  assert.deepEqual(value, { note: `call ${REDACTED_EMAIL}, token ${REDACTED}, header Bearer ${REDACTED}`, list: [REDACTED, REDACTED, REDACTED, "plain"] });
});

test("redaction returns a new value and leaves its input alone", () => {
  const input = { access_token: "t", nested: { email: "a@b.co" }, list: [{ password: "p" }] };
  const snapshot = structuredClone(input);

  const { value } = redact(input);

  assert.deepEqual(input, snapshot);
  assert.ok(value !== input, "a new object, not the input");
});

test("empty strings, numbers, booleans and null are left alone", () => {
  const { value, lines } = redact({ token: "", password: 12345, secret: null, email: false });

  assert.deepEqual(value, { token: "", password: 12345, secret: null, email: false });
  assert.deepEqual(lines, []);
});

test("--keep opts a category or a name out of redaction", () => {
  const input = { access_token: JWT, email: "jane@example.com", phone: "555" };

  assert.deepEqual(redact(input, parsePolicy("tokens", undefined)).value, { access_token: JWT, email: REDACTED_EMAIL, phone: REDACTED });
  assert.deepEqual(redact(input, parsePolicy("pii", undefined)).value, { access_token: REDACTED, email: "jane@example.com", phone: "555" });
  assert.deepEqual(redact(input, parsePolicy("Email", undefined)).value, { access_token: REDACTED, email: "jane@example.com", phone: REDACTED });
  assert.deepEqual(redact(input, parsePolicy("all", undefined)).value, input);
});

test("--keep tokens also keeps token-shaped values, and --keep pii keeps email-shaped values", () => {
  const input = { note: `${JWT} jane@example.com` };

  assert.deepEqual(redact(input, parsePolicy("tokens", undefined)).value, { note: `${JWT} ${REDACTED_EMAIL}` });
  assert.deepEqual(redact(input, parsePolicy("pii", undefined)).value, { note: `${REDACTED} jane@example.com` });
});

test("--redact adds names and wins over --keep", () => {
  const { value } = redact({ nickname: "Rexy", email: "a@b.co", name: "Rex" }, parsePolicy("all", "nickname,Email"));

  assert.deepEqual(value, { nickname: REDACTED, email: REDACTED_EMAIL, name: "Rex" });
});

test("the policy says what was kept", () => {
  assert.equal(describeKept(DEFAULT), undefined);
  assert.equal(describeKept(parsePolicy("tokens, authorization", undefined)), "tokens, authorization");
});

test("credential, cookie and personal-data headers are dropped unless kept or carrying a known secret", () => {
  const keeps = (name: string, policy = DEFAULT, known = never): boolean => keepsHeader(name, "value", policy, "request headers", createReport(), known);

  assert.equal(keeps("Authorization"), false);
  assert.equal(keeps("X-Api-Key"), false);
  assert.equal(keeps("Cookie"), false);
  assert.equal(keeps("set-cookie"), false);
  assert.equal(keeps("proxy-authorization"), false);
  assert.equal(keeps("X-User-Email"), false);
  assert.equal(keeps("x-request-id"), true);
  assert.equal(keeps("Authorization", DEFAULT, () => true), true);
  assert.equal(keeps("Cookie", DEFAULT, () => true), false);
  assert.equal(keeps("Authorization", parsePolicy("authorization", undefined)), true);
  assert.equal(keeps("Cookie", parsePolicy("cookies", undefined)), true);
  assert.equal(keeps("Cookie", parsePolicy("tokens", undefined)), false);
  assert.equal(keeps("x-tenant", parsePolicy(undefined, "x-tenant")), false);
  assert.equal(keeps("Authorization", parsePolicy("all", "authorization"), () => true), false);
});

test("a dropped header is reported by name, never by value", () => {
  const report = createReport();

  keepsHeader("Authorization", `Bearer ${JWT}`, DEFAULT, "request headers", report, never);

  assert.deepEqual(report.lines(), ["request headers: authorization"]);
});

test("credential and personal-data query parameters are redacted", () => {
  const report = createReport();

  const path = redactQuery(`/pets?limit=5&access_token=${JWT}&email=jane%40example.com&q=a%20b&flag`, DEFAULT, report);

  assert.equal(path, `/pets?limit=5&access_token=${encodeURIComponent(REDACTED)}&email=${encodeURIComponent(REDACTED_EMAIL)}&q=a%20b&flag`);
  assert.deepEqual(report.lines(), ["request query: access_token, email"]);
});

test("a path without credentials is returned unchanged", () => {
  assert.equal(redactQuery("/pets/p%201?limit=5", DEFAULT, createReport()), "/pets/p%201?limit=5");
  assert.equal(redactQuery("/pets", DEFAULT, createReport()), "/pets");
  assert.equal(redactQuery(`/pets?api_key=${JWT}`, parsePolicy("tokens", undefined), createReport()), `/pets?api_key=${JWT}`);
});
