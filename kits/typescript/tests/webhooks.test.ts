// @requirement SDKL-HOOK-001
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { hmac, hmacSha256, sha1, sha256, sha512, verifyWebhook, WebhookSignatureError, type HmacAlgorithm, type WebhookSignature } from "../src/webhooks.ts";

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

test("SHA-1, SHA-512 and HMAC over all three match the RFC 2202 and RFC 4231 vectors and node:crypto", () => {
  assert.equal(hex(sha1(text("abc"))), "a9993e364706816aba3e25717850c26c9cd0d89d");
  assert.equal(hex(sha512(text("abc"))), "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f");
  assert.equal(hex(hmac("sha1", new Uint8Array(20).fill(0x0b), text("Hi There"))), "b617318655057264e28bc0b6fb378c8ef146be00");
  assert.equal(hex(hmac("sha512", new Uint8Array(20).fill(0x0b), text("Hi There"))), "87aa7cdea5ef619d4ff0b4241a1d6cb02379f4e2ce4ec2787ad0b30545e17cdedaa833b7d6b8a702038b274eaea3f4e4be9d914eeb61f1702e696c203a126854");
  // Lengths around the padding boundaries of both block sizes, and keys longer than a block.
  for (const size of [0, 1, 55, 56, 63, 64, 65, 111, 112, 119, 120, 127, 128, 129, 1000]) {
    const data = Uint8Array.from({ length: size }, (_, i) => (i * 7 + 3) % 256);
    assert.equal(hex(sha1(data)), createHash("sha1").update(data).digest("hex"), `sha1 ${size}`);
    assert.equal(hex(sha512(data)), createHash("sha512").update(data).digest("hex"), `sha512 ${size}`);
    for (const algorithm of ["sha1", "sha256", "sha512"] as const) {
      assert.equal(hex(hmac(algorithm, data, text("message"))), createHmac(algorithm, data).update(text("message")).digest("hex"), `hmac ${algorithm} key ${size}`);
    }
  }
});

const STRIPE: WebhookSignature = { header: "stripe-signature", encoding: "hex", composite: { separator: ",", signatureKey: "v1" }, signed: "{@t}.{body}", timestamp: { key: "t", toleranceSeconds: 300 }, secret: "text" };
const stripeHeader = (secret: string, body: string, stamp: string, extra = ""): string => `t=${stamp},${extra}v1=${createHmac("sha256", secret).update(`${stamp}.${body}`, "utf8").digest("hex")}`;

test("verifies a composite header (Stripe t=…,v1=…): the timestamp and any v1 signature, other versions ignored", () => {
  const body = '{"id":"evt_1"}';
  const good = stripeHeader("whsec_live", body, "1700000000");
  assert.doesNotThrow(() => verifyWebhook(STRIPE, body, { "Stripe-Signature": good }, "whsec_live", 1700000100));
  assert.doesNotThrow(() => verifyWebhook(STRIPE, body, { "stripe-signature": stripeHeader("whsec_live", body, "1700000000", "v0=deadbeef,v1=00,") }, "whsec_live", 1700000000));
  assert.doesNotThrow(() => verifyWebhook(STRIPE, body, { "stripe-signature": good.replace(",v1=", ",v1=00,v1=") }, "whsec_live", 1700000000));
  // A v0 signature alone does not count.
  const onlyV0 = `t=1700000000,v0=${good.split("v1=")[1]}`;
  assert.throws(() => verifyWebhook(STRIPE, body, { "stripe-signature": onlyV0 }, "whsec_live", 1700000000), /no signature matches/);
});

test("refuses composite headers that are stale, have no timestamp parameter, a changed body or the wrong secret", () => {
  const body = '{"id":"evt_1"}';
  const good = stripeHeader("whsec_live", body, "1700000000");
  const refuses = (run: () => void, message: RegExp): void => assert.throws(run, (error: unknown) => error instanceof WebhookSignatureError && message.test(error.message));
  refuses(() => verifyWebhook(STRIPE, body, { "stripe-signature": good }, "whsec_live", 1700000301), /more than 300 s from now/);
  refuses(() => verifyWebhook(STRIPE, body, { "stripe-signature": good }, "whsec_live", 1699999699), /more than 300 s from now/);
  refuses(() => verifyWebhook(STRIPE, body, { "stripe-signature": good.replace("t=1700000000,", "") }, "whsec_live", 1700000000), /missing or invalid t in the stripe-signature header/);
  refuses(() => verifyWebhook(STRIPE, body, { "stripe-signature": good.replace("t=1700000000", "t=abc") }, "whsec_live", 1700000000), /missing or invalid t in the stripe-signature header/);
  refuses(() => verifyWebhook(STRIPE, body + " ", { "stripe-signature": good }, "whsec_live", 1700000000), /no signature matches/);
  refuses(() => verifyWebhook(STRIPE, body, { "stripe-signature": good }, "whsec_other", 1700000000), /no signature matches/);
  refuses(() => verifyWebhook(STRIPE, body, {}, "whsec_live", 1700000000), /missing stripe-signature header/);
  // The timestamp is signed: moving it to a fresh time does not make an old signature valid.
  refuses(() => verifyWebhook(STRIPE, body, { "stripe-signature": good.replace("t=1700000000", "t=1700000200") }, "whsec_live", 1700000200), /no signature matches/);
});

test("accepts any of several secrets (rotation), with a bad secret among them, and refuses none", () => {
  const body = '{"id":"evt_1"}';
  const header = { "stripe-signature": stripeHeader("whsec_previous", body, "1700000000") };
  assert.doesNotThrow(() => verifyWebhook(STRIPE, body, header, ["whsec_current", "whsec_previous"], 1700000000));
  assert.doesNotThrow(() => verifyWebhook(STRIPE, body, header, ["whsec_previous"], 1700000000));
  assert.throws(() => verifyWebhook(STRIPE, body, header, ["whsec_current", "whsec_older"], 1700000000), /no signature matches/);
  assert.throws(() => verifyWebhook(STRIPE, body, header, [], 1700000000), (error: unknown) => error instanceof WebhookSignatureError && /no secret/.test(error.message));

  // A secret that is not valid base64 does not stop the others from being tried; alone it is reported.
  assert.doesNotThrow(() => verifyWebhook(STANDARD, BODY, HEADERS, ["whsec_not base64!", SECRET], 1614265330));
  assert.throws(() => verifyWebhook(STANDARD, BODY, HEADERS, "whsec_not base64!", 1614265330), /the secret is not valid base64/);
  assert.throws(() => verifyWebhook(STANDARD, BODY, HEADERS, ["whsec_not base64!", "whsec_AAAA"], 1614265330), /no signature matches/);
});

test("verifies webhooks signed with HMAC-SHA1 and HMAC-SHA512, hex or base64, with a prefix", () => {
  const body = '{"hello":"world"}';
  for (const [algorithm, encoding, prefix] of [["sha1", "hex", "sha1="], ["sha512", "base64", "v1,"], ["sha512", "hex", ""], ["sha1", "base64", ""]] as const) {
    const signature: WebhookSignature = { algorithm: algorithm as HmacAlgorithm, header: "x-signature", encoding, prefix, signed: "{body}", secret: "text" };
    const sent = prefix + createHmac(algorithm, "s3cret").update(body, "utf8").digest(encoding);
    assert.doesNotThrow(() => verifyWebhook(signature, body, { "x-signature": sent }, "s3cret", 0), `${algorithm} ${encoding}`);
    assert.throws(() => verifyWebhook(signature, body, { "x-signature": sent }, "other", 0), /no signature matches/, `${algorithm} ${encoding} secret`);
  }
  // The algorithm matters: a SHA-256 signature does not verify as SHA-1 or SHA-512.
  const sha256Signature = "sha256=" + createHmac("sha256", "s3cret").update(body, "utf8").digest("hex");
  for (const algorithm of ["sha1", "sha512"] as const) {
    assert.throws(() => verifyWebhook({ algorithm, header: "x-signature", encoding: "hex", prefix: "sha256=", signed: "{body}", secret: "text" }, body, { "x-signature": sha256Signature }, "s3cret", 0), /no signature matches/);
  }
});

test("a composite header without a timestamp tolerance still verifies, and its parameters can be signed with headers", () => {
  const signature: WebhookSignature = { header: "x-sig", encoding: "hex", composite: { separator: ";", signatureKey: "s" }, signed: "{x-id}.{@ts}.{body}", secret: "text" };
  const mac = createHmac("sha256", "k").update("id1.55.b", "utf8").digest("hex");
  assert.doesNotThrow(() => verifyWebhook(signature, "b", { "x-id": "id1", "x-sig": `ts=55; s=${mac}` }, "k", 0));
  assert.throws(() => verifyWebhook(signature, "b", { "x-id": "id1", "x-sig": `s=${mac}` }, "k", 0), /missing ts in the x-sig header/);
  assert.throws(() => verifyWebhook(signature, "b", { "x-sig": `ts=55;s=${mac}` }, "k", 0), /missing x-id header/);
});
