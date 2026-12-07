// webhook() and hmacSignature(): requests the API sends to its users, verified and read by the generated SDKs.

import type { HmacAlgorithm, HmacSignature } from "@sdkloom/ir";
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
 * An HMAC signature (SHA-256 unless `algorithm` is "sha1" or "sha512"). `signed` is the signed text, `{body}` the raw body,
 * `{name}` a header's value and `{@name}` a parameter of a composite header. Examples:
 * Standard Webhooks: { header: "webhook-signature", encoding: "base64", prefix: "v1,", separator: " ",
 * signed: "{webhook-id}.{webhook-timestamp}.{body}", timestamp: { header: "webhook-timestamp", toleranceSeconds: 300 },
 * secret: "base64", secretPrefix: "whsec_" }; GitHub: { header: "x-hub-signature-256", encoding: "hex",
 * prefix: "sha256=", signed: "{body}", secret: "text" }; Stripe (`stripe-signature: t=...,v1=...`): { header: "stripe-signature",
 * encoding: "hex", composite: { separator: ",", signatureKey: "v1" }, signed: "{@t}.{body}",
 * timestamp: { key: "t", toleranceSeconds: 300 }, secret: "text" }.
 */
export function hmacSignature(spec: Omit<HmacSignature, "kind" | "algorithm"> & { readonly algorithm?: HmacAlgorithm }): HmacSignature {
  return { kind: "hmac", ...spec, algorithm: spec.algorithm ?? "sha256" };
}
