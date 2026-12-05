// Helpers a middleware may call: written in TypeScript here, and mapped to each target language's kit when the
// middleware is transpiled (spec/subset.md, SL-T010).

import { createHmac, randomUUID as nodeRandomUUID } from "node:crypto";

/** A random version 4 UUID in lower case, e.g. for an Idempotency-Key header. */
export function randomUUID(): string {
  return nodeRandomUUID();
}

/** HMAC-SHA256 of UTF-8 text with a UTF-8 key, in lower-case hex. */
export function hmacSha256Hex(key: string, text: string): string {
  return createHmac("sha256", key).update(text, "utf8").digest("hex");
}

/** HMAC-SHA256 of UTF-8 text with a UTF-8 key, in Base64. */
export function hmacSha256Base64(key: string, text: string): string {
  return createHmac("sha256", key).update(text, "utf8").digest("base64");
}
