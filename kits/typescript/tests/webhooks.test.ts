// @requirement SDKL-HOOK-001
import { test } from "node:test";
import assert from "node:assert/strict";
import { hmacSha256, sha256, verifyWebhook, WebhookSignatureError, type WebhookSignature } from "../src/webhooks.ts";

const hex = (bytes: Uint8Array): string => [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
const text = (value: string): Uint8Array => new TextEncoder().encode(value);

test("SHA-256 and HMAC-SHA256 match FIPS 180 and RFC 4231", () => {
  assert.equal(hex(sha256(text("abc"))), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.equal(hex(sha256(new Uint8Array(1_000_000).fill(0x61))), "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0");
  assert.equal(hex(hmacSha256(new Uint8Array(20).fill(0x0b), text("Hi There"))), "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7");
  assert.equal(hex(hmacSha256(text("Jefe"), text("what do ya want for nothing?"))), "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
  assert.equal(hex(hmacSha256(new Uint8Array(131).fill(0xaa), text("Test Using Larger Than Block-Size Key - Hash Key First"))), "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54");
});

const STANDARD: WebhookSignature = {
  header: "webhook-signature",
  encoding: "base64",
  prefix: "v1,",
  separator: " ",
  signed: "{webhook-id}.{webhook-timestamp}.{body}",
  timestamp: { header: "webhook-timestamp", toleranceSeconds: 300 },
  secret: "base64",
  secretPrefix: "whsec_",
};
const SECRET = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
const BODY = '{"test": 2432232314}';
const HEADERS = { "Webhook-Id": "msg_p5jXN8AQM9LWM0D4loKWxJek", "webhook-timestamp": "1614265330", "webhook-signature": "v1,bad v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=" };

test("verifies the Standard Webhooks example: any signature in the list, header names in any case", () => {
  assert.doesNotThrow(() => verifyWebhook(STANDARD, BODY, HEADERS, SECRET, 1614265330));
  assert.doesNotThrow(() => verifyWebhook(STANDARD, text(BODY), new Headers(HEADERS), SECRET, 1614265330 + 300));
});

test("refuses a changed body, a wrong secret, an old or future timestamp and missing headers", () => {
  const refuses = (run: () => void, message: RegExp): void => assert.throws(run, (error: unknown) => error instanceof WebhookSignatureError && error.name === "WebhookSignatureError" && message.test(error.message));
  refuses(() => verifyWebhook(STANDARD, BODY.replace("2", "3"), HEADERS, SECRET, 1614265330), /no signature matches/);
  refuses(() => verifyWebhook(STANDARD, BODY, HEADERS, "whsec_AAAA", 1614265330), /no signature matches/);
  refuses(() => verifyWebhook(STANDARD, BODY, HEADERS, SECRET, 1614265330 + 301), /more than 300 s from now/);
  refuses(() => verifyWebhook(STANDARD, BODY, HEADERS, SECRET, 1614265330 - 301), /more than 300 s from now/);
  refuses(() => verifyWebhook(STANDARD, BODY, { ...HEADERS, "webhook-signature": undefined }, SECRET, 1614265330), /missing webhook-signature header/);
  refuses(() => verifyWebhook(STANDARD, BODY, { "webhook-signature": "v1,x" }, SECRET, 1614265330), /missing or invalid webhook-timestamp header/);
});

test("verifies a hex signature of the body alone with a text secret (GitHub style)", () => {
  const github: WebhookSignature = { header: "x-hub-signature-256", encoding: "hex", prefix: "sha256=", signed: "{body}", secret: "text" };
  const body = '{"zen":"Design for failure."}';
  const signature = "sha256=" + hex(hmacSha256(text("It is a secret"), text(body)));

  assert.doesNotThrow(() => verifyWebhook(github, body, { "x-hub-signature-256": signature }, "It is a secret", 0));
  assert.throws(() => verifyWebhook(github, body, { "x-hub-signature-256": signature.replace("sha256=", "sha1=") }, "It is a secret", 0), (error: unknown) => error instanceof WebhookSignatureError);
});
