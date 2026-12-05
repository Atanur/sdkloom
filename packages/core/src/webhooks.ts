// webhook() and hmacSignature(): requests the API sends to its users, verified and read by the generated SDKs.

import type { HmacSignature } from "@sdkloom/ir";
import type { Type } from "./types.ts";

export interface WebhookDef {
  readonly kind: "webhook";
  readonly payload: Type<unknown>;
  readonly signature: HmacSignature;
  readonly doc?: string;
}

export function webhook(spec: { readonly payload: Type<unknown>; readonly signature: HmacSignature; readonly doc?: string }): WebhookDef {
  return { kind: "webhook", ...spec };
}

/**
 * An HMAC-SHA256 signature. `signed` is the signed text, `{body}` the raw body and `{name}` a header's value. Examples:
 * Standard Webhooks: { header: "webhook-signature", encoding: "base64", prefix: "v1,", separator: " ",
 * signed: "{webhook-id}.{webhook-timestamp}.{body}", timestamp: { header: "webhook-timestamp", toleranceSeconds: 300 },
 * secret: "base64", secretPrefix: "whsec_" }; GitHub: { header: "x-hub-signature-256", encoding: "hex",
 * prefix: "sha256=", signed: "{body}", secret: "text" }.
 */
export function hmacSignature(spec: Omit<HmacSignature, "kind" | "algorithm">): HmacSignature {
  return { kind: "hmac", algorithm: "sha256", ...spec };
}
