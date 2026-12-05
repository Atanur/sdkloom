// sdkloom TypeScript kit: helpers middleware may call (imported from @sdkloom/core when the middleware is written).

import { hmacSha256 } from "./webhooks.ts";

// @block       middleware.helpers
// @summary     randomUUID() makes a version 4 UUID from the platform's cryptographic random source (Math.random only where none exists); hmacSha256Hex and hmacSha256Base64 sign UTF-8 text with a UTF-8 key.
// @versions    >=18
// @source      [1] https://www.rfc-editor.org/rfc/rfc9562#section-5.4
// @quote       [1] "UUIDv4 is meant for generating UUIDs from truly random or pseudorandom numbers."
// @source      [2] https://developer.mozilla.org/en-US/docs/Web/API/Crypto/getRandomValues
// @quote       [2] "The Crypto.getRandomValues() method lets you get cryptographically strong random values."
// @retrieved   2026-12-06
// @tests       tests/helpers.test.ts
// @requirement SDKL-HELP-001

interface WebCrypto {
  getRandomValues?(array: Uint8Array): Uint8Array;
}

function randomBytes(count: number): Uint8Array {
  const bytes = new Uint8Array(count);
  const crypto = (globalThis as { readonly crypto?: WebCrypto }).crypto;
  if (crypto?.getRandomValues !== undefined) return crypto.getRandomValues(bytes);
  return bytes.map(() => Math.floor(Math.random() * 256));
}

const hex = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

/** A random version 4 UUID in lower case, e.g. "3f2b8c1e-7d4a-4f6b-9a2e-5c8d1b0e7f3a". */
export function randomUUID(): string {
  const bytes = randomBytes(16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const text = hex(bytes);
  return `${text.slice(0, 8)}-${text.slice(8, 12)}-${text.slice(12, 16)}-${text.slice(16, 20)}-${text.slice(20)}`;
}

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

/** HMAC-SHA256 of the text, in lower-case hex. */
export function hmacSha256Hex(key: string, text: string): string {
  return hex(hmacSha256(utf8(key), utf8(text)));
}

/** HMAC-SHA256 of the text, in Base64. */
export function hmacSha256Base64(key: string, text: string): string {
  return btoa(String.fromCharCode(...hmacSha256(utf8(key), utf8(text))));
}
// @end
