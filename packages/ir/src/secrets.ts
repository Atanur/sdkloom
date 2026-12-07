// Which values must never be written to a log, a debug string or an error message.

import type { TypeNode } from "./ir.ts";

/**
 * Whether a value of this type is a secret itself: a t.secret(), or a list, map or oneOf that holds one. Generated
 * formatters write "[REDACTED]" for such a field. Named types (refs) redact their own fields.
 */
export function holdsSecret(node: TypeNode): boolean {
  switch (node.kind) {
    case "primitive":
      return node.name === "secret";
    case "list":
      return holdsSecret(node.item);
    case "map":
      return holdsSecret(node.value);
    case "oneOf":
      return node.variants.some(holdsSecret);
    default:
      return false;
  }
}
