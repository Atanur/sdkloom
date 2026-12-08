// Media types an operation names (its request Content-Type and response Accept) and what they mean for the SDK.

import type { Operation } from "./ir.ts";

const TOKEN = "[A-Za-z0-9!#$&^_.+-]+";
const PARAMETER = `\\s*;\\s*${TOKEN}=(?:${TOKEN}|"[^"\\r\\n]*")`;
const MEDIA_TYPE = new RegExp(`^${TOKEN}/${TOKEN}(?:${PARAMETER})*$`);

/** True for a media type such as `text/csv` or `application/json; charset=utf-8` (RFC 9110, 8.3.1). */
export function isMediaType(value: unknown): value is string {
  return typeof value === "string" && MEDIA_TYPE.test(value);
}

/** True for application/json and the structured-syntax suffix +json (application/merge-patch+json, application/vnd.api+json). */
export function isJsonMediaType(mediaType: string): boolean {
  const essence = (mediaType.split(";")[0] ?? "").trim().toLowerCase();
  return essence === "application/json" || essence.endsWith("+json");
}

/**
 * The operation's result is read as text: its `accept` names a media type that is not JSON and it returns a string
 * (text/plain, text/csv, application/xml). With bytes or a stream the same `accept` only changes the Accept header.
 */
export function textResult(operation: Pick<Operation, "accept" | "returns" | "events">): boolean {
  return (
    operation.accept !== undefined &&
    !isJsonMediaType(operation.accept) &&
    operation.events === undefined &&
    operation.returns?.kind === "primitive" &&
    operation.returns.name === "string"
  );
}
