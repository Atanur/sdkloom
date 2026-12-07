// Which values must never be written to a log, a debug string or an error message.

import type { Field, TypeNode } from "./ir.ts";

/** The text every generated and kit formatter writes in place of a secret value. */
export const REDACTED = "[REDACTED]";

/** Whether a value of this type is a secret itself: a t.secret(), or a list or map of them. Named types redact their own fields. */
export function holdsSecret(node: TypeNode): boolean {
  switch (node.kind) {
    case "primitive":
      return node.name === "secret";
    case "list":
      return holdsSecret(node.item);
    case "map":
      return holdsSecret(node.value);
    default:
      return false;
  }
}

/** The fields of a model or of the client options that hold secrets. */
export function secretFields(fields: readonly Field[]): readonly Field[] {
  return fields.filter((field) => holdsSecret(field.type));
}
