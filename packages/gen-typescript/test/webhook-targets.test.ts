// What the six generators write for webhooks that rotate secrets, use composite signature headers and other hash functions.
// String-level checks only: they need nothing but Node.js.

import { test } from "node:test";
import assert from "node:assert/strict";
import type { HmacSignature, Ir } from "@sdkloom/ir";
import { emitWebhooks as csharp } from "../../gen-csharp/src/emit-webhooks.ts";
import { emitWebhooks as go } from "../../gen-go/src/emit-webhooks.ts";
import { emitWebhooks as java } from "../../gen-java/src/emit-webhooks.ts";
import { emitWebhooks as python } from "../../gen-python/src/emit-webhooks.ts";
import { PY3 } from "../../gen-python/src/style.ts";
import { emitWebhooks as rust } from "../../gen-rust/src/emit-webhooks.ts";
import { emitWebhooks as typescript } from "../src/emit-webhooks.ts";

const STANDARD: HmacSignature = {
  kind: "hmac",
  algorithm: "sha256",
  header: "webhook-signature",
  encoding: "base64",
  prefix: "v1,",
  separator: " ",
  signed: "{webhook-id}.{webhook-timestamp}.{body}",
  timestamp: { header: "webhook-timestamp", toleranceSeconds: 300 },
  secret: "base64",
  secretPrefix: "whsec_",
};
const STRIPE: HmacSignature = {
  kind: "hmac",
  algorithm: "sha512",
  header: "stripe-signature",
  encoding: "hex",
  composite: { separator: ",", signatureKey: "v1" },
  signed: "{@t}.{body}",
  timestamp: { key: "t", toleranceSeconds: 300 },
  secret: "text",
};

const payload = { kind: "primitive", name: "string" } as const;
const ir: Ir = {
  irVersion: 0,
  name: "Payments",
  servers: [{ name: "production", url: "https://api.example.com" }],
  defaultServer: "production",
  use: [],
  middlewares: [],
  types: [],
  operations: [],
  webhooks: [
    { name: "paymentEvents", payload, signature: STANDARD },
    { name: "stripeEvents", payload, signature: STRIPE },
  ],
};

test("TypeScript: one secret or a list, SHA-256 left to the kit's default, the composite header and its timestamp parameter kept", () => {
  const text = typescript(ir, "// header");
  assert.match(text, /secret: string \| readonly string\[\]/);
  assert.match(text, /const PAYMENT_EVENTS_SIGNATURE: WebhookSignature = \{"header":"webhook-signature"/);
  assert.doesNotMatch(text, /PAYMENT_EVENTS_SIGNATURE[^\n]*"algorithm"/);
  assert.match(text, /STRIPE_EVENTS_SIGNATURE[^\n]*"algorithm":"sha512"[^\n]*"composite":\{"separator":",","signatureKey":"v1"\}[^\n]*"signed":"\{@t\}\.\{body\}"[^\n]*"timestamp":\{"key":"t","toleranceSeconds":300\}/);
});

test("Python: the secret is a string or a sequence, and the signature dict carries the algorithm and composite header", () => {
  const text = python(ir, "# header", PY3);
  assert.match(text, /secret: Union\[str, Sequence\[str\]\]/);
  assert.match(text, /_STRIPE_EVENTS_SIGNATURE = \{"algorithm": "sha512", "header": "stripe-signature"[^\n]*"composite": \{"separator": ",", "signatureKey": "v1"\}[^\n]*"timestamp": \{"key": "t", "toleranceSeconds": 300\}/);
  assert.doesNotMatch(text, /_PAYMENT_EVENTS_SIGNATURE = \{"algorithm"/);
});

test("Rust: the secret is any WebhookSecrets, the algorithm is explicit, a header or parameter timestamp is spelled out", () => {
  const text = rust(ir, "// header");
  assert.equal((text.match(/secret: impl WebhookSecrets/g) ?? []).length, 4);
  assert.match(text, /PAYMENT_EVENTS_SIGNATURE: WebhookSignature = WebhookSignature \{ algorithm: "sha256", header: "webhook-signature"[^\n]*composite: None[^\n]*timestamp: Some\(WebhookTimestamp::Header\("webhook-timestamp", 300\)\)/);
  assert.match(text, /STRIPE_EVENTS_SIGNATURE: WebhookSignature = WebhookSignature \{ algorithm: "sha512"[^\n]*composite: Some\(\(",", "v1"\)\)[^\n]*timestamp: Some\(WebhookTimestamp::Parameter\("t", 300\)\)/);
});

test("Go: the current secret then the previous ones, the algorithm left empty for SHA-256", () => {
  const text = go(ir, "// header", "payments", "example.com/acme/payments");
  assert.match(text, /func VerifyPaymentEventsWebhook\(body \[\]byte, headers http\.Header, secret string, previous \.\.\.string\)/);
  assert.match(text, /func VerifyPaymentEventsWebhookAt\(body \[\]byte, headers http\.Header, secret string, nowSeconds int64, previous \.\.\.string\)/);
  assert.match(text, /VerifyWebhook\(paymentEventsSignature, body, headers, secret, nowSeconds, previous\.\.\.\)/);
  assert.doesNotMatch(text, /paymentEventsSignature = [^\n]*Algorithm/);
  assert.match(text, /stripeEventsSignature = [^\n]*Algorithm: "sha512"[^\n]*CompositeSeparator: ","[^\n]*SignatureKey: "v1"[^\n]*TimestampKey: "t", ToleranceSeconds: 300/);
});

test("Java: overloads for one secret and a List, with the algorithm and composite fields in the signature", () => {
  const text = java(ir, "// header", "com.acme.payments");
  assert.match(text, /verifyPaymentEvents\(byte\[\] body, Map<String, String> headers, String secret\)/);
  assert.match(text, /verifyPaymentEvents\(byte\[\] body, Map<String, String> headers, List<String> secrets, long nowSeconds\)/);
  assert.match(text, /new Webhooks\.Signature\("sha512", "stripe-signature", "hex", null, null, ",", "v1", "\{@t\}\.\{body\}", null, "t", 300L, "text", null\)/);
});

test("C#: overloads for one secret and a list of them, with the algorithm and composite fields in the signature", () => {
  const text = csharp(ir, "// header", "Acme.Payments");
  assert.match(text, /VerifyPaymentEvents\(byte\[\] body, IEnumerable<KeyValuePair<string, string>> headers, string secret, long\? nowSeconds = null\)/);
  assert.match(text, /VerifyPaymentEvents\(byte\[\] body, IEnumerable<KeyValuePair<string, string>> headers, IEnumerable<string> secrets, long\? nowSeconds = null\)/);
  assert.match(text, /new WebhookSignature\("sha512", "stripe-signature", "hex", null, null, ",", "v1", "\{@t\}\.\{body\}", null, "t", 300L, "text", null\)/);
});
