// sdkloom TypeScript kit: verifying the signature of a webhook the API sent, and the HMAC-SHA256 it needs. Written here
// rather than on WebCrypto so it is synchronous and runs the same on Node.js 18, browsers and edge workers.

// @block       crypto.hmac_sha256
// @summary     SHA-256 and HMAC-SHA256 over bytes, checked against the RFC 4231 test vectors.
// @versions    >=18
// @source      [1] https://www.rfc-editor.org/rfc/rfc2104
// @quote       [1] "HMAC can be used with any iterative cryptographic hash function, e.g., MD5, SHA-1, in combination with a secret shared key."
// @source      [2] https://www.rfc-editor.org/rfc/rfc4231
// @quote       [2] "This document provides test vectors for the HMAC-SHA-224, HMAC-SHA-256, HMAC-SHA-384, and HMAC-SHA-512 message authentication schemes."
// @retrieved   2026-12-05
// @tests       tests/webhooks.test.ts
// @requirement SDKL-HOOK-001

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const rotate = (value: number, bits: number): number => (value >>> bits) | (value << (32 - bits));

/** SHA-256 of the bytes. */
export function sha256(data: Uint8Array): Uint8Array {
  const length = data.length;
  const padded = new Uint8Array(Math.ceil((length + 9) / 64) * 64);
  padded.set(data);
  padded[length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor((length * 8) / 2 ** 32));
  view.setUint32(padded.length - 4, (length * 8) >>> 0);
  const hash = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i += 1) {
      const a = w[i - 15] ?? 0;
      const b = w[i - 2] ?? 0;
      w[i] = ((w[i - 16] ?? 0) + (rotate(a, 7) ^ rotate(a, 18) ^ (a >>> 3)) + (w[i - 7] ?? 0) + (rotate(b, 17) ^ rotate(b, 19) ^ (b >>> 10))) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = [hash[0] ?? 0, hash[1] ?? 0, hash[2] ?? 0, hash[3] ?? 0, hash[4] ?? 0, hash[5] ?? 0, hash[6] ?? 0, hash[7] ?? 0];
    for (let i = 0; i < 64; i += 1) {
      const t1 = (h + (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) + ((e & f) ^ (~e & g)) + (K[i] ?? 0) + (w[i] ?? 0)) >>> 0;
      const t2 = ((rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      [h, g, f, e, d, c, b, a] = [g, f, e, (d + t1) >>> 0, c, b, a, (t1 + t2) >>> 0];
    }
    [a, b, c, d, e, f, g, h].forEach((value, i) => {
      hash[i] = ((hash[i] ?? 0) + value) >>> 0;
    });
  }
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  hash.forEach((value, i) => outView.setUint32(i * 4, value));
  return out;
}

/** HMAC-SHA256 of the message with the key (RFC 2104). */
export function hmacSha256(key: Uint8Array, message: Uint8Array): Uint8Array {
  return hmac("sha256", key, message);
}
// @end

// @block       crypto.hmac_sha1_sha512
// @summary     SHA-1 (RFC 3174) and SHA-512 (FIPS 180-4) and the generic HMAC (RFC 2104) over SHA-1, SHA-256 and SHA-512, for webhooks signed with them; checked against the RFC 2202 and RFC 4231 test vectors.
// @versions    >=18
// @source      [1] https://www.rfc-editor.org/rfc/rfc2104
// @quote       [1] "HMAC can be used with any iterative cryptographic hash function, e.g., MD5, SHA-1, in combination with a secret shared key."
// @source      [2] https://www.rfc-editor.org/rfc/rfc4231
// @quote       [2] "This document provides test vectors for the HMAC-SHA-224, HMAC-SHA-256, HMAC-SHA-384, and HMAC-SHA-512 message authentication schemes."
// @source      [3] https://www.rfc-editor.org/rfc/rfc2202
// @quote       [3] "Test Cases for HMAC-MD5 and HMAC-SHA-1"
// @retrieved   2026-12-05
// @tests       tests/webhooks.test.ts
// @requirement SDKL-HOOK-001

/** The hash functions a webhook may be signed with. */
export type HmacAlgorithm = "sha1" | "sha256" | "sha512";

/** Pads the message as SHA-1, SHA-256 and SHA-512 do: 0x80, zeros, then the bit length in `lengthBytes` big-endian bytes. */
function pad(data: Uint8Array, block: number, lengthBytes: number): Uint8Array {
  const padded = new Uint8Array(Math.ceil((data.length + 1 + lengthBytes) / block) * block);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor((data.length * 8) / 2 ** 32));
  view.setUint32(padded.length - 4, (data.length * 8) >>> 0);
  return padded;
}

/** SHA-1 of the bytes. */
export function sha1(data: Uint8Array): Uint8Array {
  const padded = pad(data, 64, 8);
  const view = new DataView(padded.buffer);
  const hash = new Uint32Array([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0]);
  const w = new Uint32Array(80);
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 80; i += 1) w[i] = rotate((w[i - 3] ?? 0) ^ (w[i - 8] ?? 0) ^ (w[i - 14] ?? 0) ^ (w[i - 16] ?? 0), 31);
    let [a, b, c, d, e] = [hash[0] ?? 0, hash[1] ?? 0, hash[2] ?? 0, hash[3] ?? 0, hash[4] ?? 0];
    for (let i = 0; i < 80; i += 1) {
      const [f, k] = i < 20 ? [(b & c) | (~b & d), 0x5a827999] : i < 40 ? [b ^ c ^ d, 0x6ed9eba1] : i < 60 ? [(b & c) | (b & d) | (c & d), 0x8f1bbcdc] : [b ^ c ^ d, 0xca62c1d6];
      const next = (rotate(a, 27) + (f ?? 0) + e + (k ?? 0) + (w[i] ?? 0)) >>> 0;
      [e, d, c, b, a] = [d, c, rotate(b, 2) >>> 0, a, next];
    }
    [a, b, c, d, e].forEach((value, i) => {
      hash[i] = ((hash[i] ?? 0) + value) >>> 0;
    });
  }
  const out = new Uint8Array(20);
  const outView = new DataView(out.buffer);
  hash.forEach((value, i) => outView.setUint32(i * 4, value));
  return out;
}

const MASK64 = (1n << 64n) - 1n;
const K512 = [
  "428a2f98d728ae22", "7137449123ef65cd", "b5c0fbcfec4d3b2f", "e9b5dba58189dbbc",
  "3956c25bf348b538", "59f111f1b605d019", "923f82a4af194f9b", "ab1c5ed5da6d8118",
  "d807aa98a3030242", "12835b0145706fbe", "243185be4ee4b28c", "550c7dc3d5ffb4e2",
  "72be5d74f27b896f", "80deb1fe3b1696b1", "9bdc06a725c71235", "c19bf174cf692694",
  "e49b69c19ef14ad2", "efbe4786384f25e3", "0fc19dc68b8cd5b5", "240ca1cc77ac9c65",
  "2de92c6f592b0275", "4a7484aa6ea6e483", "5cb0a9dcbd41fbd4", "76f988da831153b5",
  "983e5152ee66dfab", "a831c66d2db43210", "b00327c898fb213f", "bf597fc7beef0ee4",
  "c6e00bf33da88fc2", "d5a79147930aa725", "06ca6351e003826f", "142929670a0e6e70",
  "27b70a8546d22ffc", "2e1b21385c26c926", "4d2c6dfc5ac42aed", "53380d139d95b3df",
  "650a73548baf63de", "766a0abb3c77b2a8", "81c2c92e47edaee6", "92722c851482353b",
  "a2bfe8a14cf10364", "a81a664bbc423001", "c24b8b70d0f89791", "c76c51a30654be30",
  "d192e819d6ef5218", "d69906245565a910", "f40e35855771202a", "106aa07032bbd1b8",
  "19a4c116b8d2d0c8", "1e376c085141ab53", "2748774cdf8eeb99", "34b0bcb5e19b48a8",
  "391c0cb3c5c95a63", "4ed8aa4ae3418acb", "5b9cca4f7763e373", "682e6ff3d6b2b8a3",
  "748f82ee5defb2fc", "78a5636f43172f60", "84c87814a1f0ab72", "8cc702081a6439ec",
  "90befffa23631e28", "a4506cebde82bde9", "bef9a3f7b2c67915", "c67178f2e372532b",
  "ca273eceea26619c", "d186b8c721c0c207", "eada7dd6cde0eb1e", "f57d4f7fee6ed178",
  "06f067aa72176fba", "0a637dc5a2c898a6", "113f9804bef90dae", "1b710b35131c471b",
  "28db77f523047d84", "32caab7b40c72493", "3c9ebe0a15c9bebc", "431d67c49c100d4c",
  "4cc5d4becb3e42b6", "597f299cfc657e2a", "5fcb6fab3ad6faec", "6c44198c4a475817",
].map((hex) => BigInt("0x" + hex));
const H512 = [
  "6a09e667f3bcc908", "bb67ae8584caa73b", "3c6ef372fe94f82b", "a54ff53a5f1d36f1",
  "510e527fade682d1", "9b05688c2b3e6c1f", "1f83d9abfb41bd6b", "5be0cd19137e2179",
].map((hex) => BigInt("0x" + hex));

const rotate64 = (value: bigint, bits: bigint): bigint => ((value >> bits) | (value << (64n - bits))) & MASK64;

/** SHA-512 of the bytes. */
export function sha512(data: Uint8Array): Uint8Array {
  const padded = pad(data, 128, 16);
  const view = new DataView(padded.buffer);
  const hash = [...H512];
  const w: bigint[] = new Array<bigint>(80).fill(0n);
  for (let offset = 0; offset < padded.length; offset += 128) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getBigUint64(offset + i * 8);
    for (let i = 16; i < 80; i += 1) {
      const a = w[i - 15] ?? 0n;
      const b = w[i - 2] ?? 0n;
      w[i] = ((w[i - 16] ?? 0n) + (rotate64(a, 1n) ^ rotate64(a, 8n) ^ (a >> 7n)) + (w[i - 7] ?? 0n) + (rotate64(b, 19n) ^ rotate64(b, 61n) ^ (b >> 6n))) & MASK64;
    }
    let [a, b, c, d, e, f, g, h] = hash;
    for (let i = 0; i < 80; i += 1) {
      const t1 = ((h ?? 0n) + (rotate64(e ?? 0n, 14n) ^ rotate64(e ?? 0n, 18n) ^ rotate64(e ?? 0n, 41n)) + (((e ?? 0n) & (f ?? 0n)) ^ (~(e ?? 0n) & MASK64 & (g ?? 0n))) + (K512[i] ?? 0n) + (w[i] ?? 0n)) & MASK64;
      const t2 = ((rotate64(a ?? 0n, 28n) ^ rotate64(a ?? 0n, 34n) ^ rotate64(a ?? 0n, 39n)) + (((a ?? 0n) & (b ?? 0n)) ^ ((a ?? 0n) & (c ?? 0n)) ^ ((b ?? 0n) & (c ?? 0n)))) & MASK64;
      [h, g, f, e, d, c, b, a] = [g, f, e, ((d ?? 0n) + t1) & MASK64, c, b, a, (t1 + t2) & MASK64];
    }
    [a, b, c, d, e, f, g, h].forEach((value, i) => {
      hash[i] = ((hash[i] ?? 0n) + (value ?? 0n)) & MASK64;
    });
  }
  const out = new Uint8Array(64);
  const outView = new DataView(out.buffer);
  hash.forEach((value, i) => outView.setBigUint64(i * 8, value));
  return out;
}

const HASHES: Readonly<Record<HmacAlgorithm, { readonly digest: (data: Uint8Array) => Uint8Array; readonly block: number }>> = {
  sha1: { digest: sha1, block: 64 },
  sha256: { digest: sha256, block: 64 },
  sha512: { digest: sha512, block: 128 },
};

/** HMAC of the message with the key (RFC 2104), with SHA-1, SHA-256 or SHA-512. */
export function hmac(algorithm: HmacAlgorithm, key: Uint8Array, message: Uint8Array): Uint8Array {
  const { digest, block } = HASHES[algorithm];
  const shortKey = key.length > block ? digest(key) : key;
  const inner = new Uint8Array(block + message.length);
  for (let i = 0; i < block; i += 1) inner[i] = (shortKey[i] ?? 0) ^ 0x36;
  inner.set(message, block);
  const innerDigest = digest(inner);
  const outer = new Uint8Array(block + innerDigest.length);
  for (let i = 0; i < block; i += 1) outer[i] = (shortKey[i] ?? 0) ^ 0x5c;
  outer.set(innerDigest, block);
  return digest(outer);
}
// @end

// @block       webhooks.verify
// @summary     Verifies a webhook's HMAC signature (SHA-1, SHA-256 or SHA-512) as the definition describes it (signed text from the body, headers and composite-header parameters; several signatures in one header, or a composite header like Stripe's t=...,v1=...; an optional timestamp tolerance against replays; one secret or a list of them for rotation), comparing in constant time, and fails with WebhookSignatureError.
// @versions    >=18
// @source      [1] https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md
// @quote       [1] "When verifying symmetric signatures, use a constant time comparison function to compare the calculated with the expected signature."
// @quote       [1] "The signature header is a space delimited list of signatures associated with this webhook."
// @quote       [1] "has a timestamp that is within some allowable tolerance of the current timestamp to prevent replay attacks."
// @source      [2] https://docs.stripe.com/webhooks
// @quote       [2] "To mitigate such attacks, Stripe includes a timestamp in the Stripe-Signature header."
// @retrieved   2026-12-05
// @tests       tests/webhooks.test.ts
// @requirement SDKL-HOOK-001

/** How a webhook is signed; the same shape as the definition's hmacSignature(). `algorithm` is "sha256" when absent. */
export interface WebhookSignature {
  readonly algorithm?: HmacAlgorithm;
  readonly header: string;
  readonly encoding: "hex" | "base64";
  readonly prefix?: string;
  readonly separator?: string;
  /** A header of `key=value` parameters (Stripe's t=...,v1=...): the values named `signatureKey` are the signatures. */
  readonly composite?: { readonly separator: string; readonly signatureKey: string };
  readonly signed: string;
  /** The timestamp is in header `header`, or in the parameter `key` of a composite signature header. */
  readonly timestamp?: { readonly header?: string; readonly key?: string; readonly toleranceSeconds: number };
  readonly secret: "text" | "base64";
  readonly secretPrefix?: string;
}

/** Request headers as a plain object (Node.js, Express) or a fetch Headers. Names are matched case-insensitively. */
export type WebhookHeaders = Readonly<Record<string, string | readonly string[] | undefined>> | { get(name: string): string | null };

/** The webhook was not signed with the secret, or is too old or too new. */
export class WebhookSignatureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebhookSignatureError";
  }
}

function headerOf(headers: WebhookHeaders, name: string): string | undefined {
  if (typeof (headers as { get?: unknown }).get === "function") return (headers as { get(name: string): string | null }).get(name) ?? undefined;
  const entry = Object.entries(headers as Record<string, string | readonly string[] | undefined>).find(([key]) => key.toLowerCase() === name);
  const value = entry?.[1];
  return Array.isArray(value) ? value.join(", ") : (value as string | undefined);
}

/** The bytes of standard base64 text, or undefined when it is not valid. */
function decodeBase64(text: string): Uint8Array | undefined {
  try {
    return Uint8Array.from(atob(text), (char: string) => char.charCodeAt(0));
  } catch {
    return undefined;
  }
}

function encode(bytes: Uint8Array, encoding: "hex" | "base64"): string {
  if (encoding === "hex") return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return btoa(String.fromCharCode(...bytes));
}

/** Equal strings, in time that does not depend on where they differ. */
function sameText(a: string, b: string): boolean {
  let difference = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) difference |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return difference === 0;
}

/** The timestamp in seconds, or a WebhookSignatureError when it is not a number or too far from now. */
function checkTimestamp(stamp: string, label: string, toleranceSeconds: number, nowSeconds: number): void {
  if (!/^[0-9]{1,15}$/.test(stamp.trim())) throw new WebhookSignatureError(`missing or invalid ${label}`);
  const sent = Number(stamp.trim());
  if (Math.abs(nowSeconds - sent) > toleranceSeconds) throw new WebhookSignatureError(`the webhook was signed at ${sent}, more than ${toleranceSeconds} s from now`);
}

/** The `key=value` parameters of a composite header, in order; items without "=" are ignored. */
function parameters(header: string, separator: string): readonly (readonly [string, string])[] {
  return header.split(separator).flatMap((item): (readonly [string, string])[] => {
    const at = item.indexOf("=");
    return at < 0 ? [] : [[item.slice(0, at).trim(), item.slice(at + 1).trim()]];
  });
}

/**
 * Throws WebhookSignatureError unless one of the header's signatures is the HMAC of the signed text for one of the secrets,
 * made in time. Pass one secret, or the current and previous ones while a secret is rotated.
 */
export function verifyWebhook(signature: WebhookSignature, body: Uint8Array | string, headers: WebhookHeaders, secret: string | readonly string[], nowSeconds: number): void {
  const secrets = typeof secret === "string" ? [secret] : [...secret];
  if (secrets.length === 0) throw new WebhookSignatureError("no secret was given to verify the webhook with");
  const raw = typeof body === "string" ? new TextEncoder().encode(body) : body;
  const timestamp = signature.timestamp;
  if (timestamp?.header !== undefined) {
    checkTimestamp(headerOf(headers, timestamp.header) ?? "", `${timestamp.header} header`, timestamp.toleranceSeconds, nowSeconds);
  }
  const given = headerOf(headers, signature.header);
  if (given === undefined) throw new WebhookSignatureError(`missing ${signature.header} header`);
  const parts = signature.composite === undefined ? [] : parameters(given, signature.composite.separator);
  if (timestamp?.key !== undefined) {
    checkTimestamp(parts.find(([key]) => key === timestamp.key)?.[1] ?? "", `${timestamp.key} in the ${signature.header} header`, timestamp.toleranceSeconds, nowSeconds);
  }
  const chunks: Uint8Array[] = [];
  for (const piece of signature.signed.split(/(\{[^{}]*\})/)) {
    if (piece === "{body}") chunks.push(raw);
    else if (piece.startsWith("{@") && piece.endsWith("}")) {
      const value = parts.find(([key]) => key === piece.slice(2, -1))?.[1];
      if (value === undefined) throw new WebhookSignatureError(`missing ${piece.slice(2, -1)} in the ${signature.header} header`);
      chunks.push(new TextEncoder().encode(value));
    } else if (piece.startsWith("{") && piece.endsWith("}")) {
      const value = headerOf(headers, piece.slice(1, -1));
      if (value === undefined) throw new WebhookSignatureError(`missing ${piece.slice(1, -1)} header`);
      chunks.push(new TextEncoder().encode(value));
    } else if (piece !== "") chunks.push(new TextEncoder().encode(piece));
  }
  const message = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
  chunks.reduce((offset, chunk) => {
    message.set(chunk, offset);
    return offset + chunk.length;
  }, 0);
  const prefix = signature.prefix ?? "";
  const candidates =
    signature.composite !== undefined
      ? parts.filter(([key]) => key === signature.composite?.signatureKey).map(([, value]) => value)
      : (signature.separator === undefined ? [given] : given.split(signature.separator)).filter((candidate) => candidate.startsWith(prefix)).map((candidate) => candidate.slice(prefix.length));
  let matched = false;
  let unusable = 0;
  for (const text of secrets) {
    const keyText = signature.secretPrefix !== undefined && text.startsWith(signature.secretPrefix) ? text.slice(signature.secretPrefix.length) : text;
    const key = signature.secret === "base64" ? decodeBase64(keyText) : new TextEncoder().encode(keyText);
    if (key === undefined) {
      unusable += 1;
      continue;
    }
    const expected = encode(hmac(signature.algorithm ?? "sha256", key, message), signature.encoding);
    // Every candidate is compared with every secret: where the match is does not show in the time taken.
    for (const candidate of candidates) matched = sameText(candidate, expected) || matched;
  }
  if (matched) return;
  if (unusable === secrets.length) throw new WebhookSignatureError("the secret is not valid base64");
  throw new WebhookSignatureError("no signature matches: the webhook was not signed with this secret, or was changed after signing");
}
// @end
