// Canonical JSON: object keys sorted at every level, 2-space indentation, trailing newline.
// Rejects anything JSON cannot represent exactly, so the same value always gives the same bytes.

import { stringifyLossless } from "./lossless-json.ts";

function isPlainObject(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function normalize(value: unknown, path: string): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean" || typeof value === "bigint") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`${path}: numbers must be finite`);
    return value;
  }
  if (value === undefined) throw new Error(`${path}: undefined cannot be represented in JSON`);
  if (typeof value === "function") throw new Error(`${path}: a function cannot be represented in JSON`);
  if (Array.isArray(value)) return value.map((item: unknown, index) => normalize(item, `${path}[${index}]`));
  if (typeof value === "object" && isPlainObject(value)) {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, normalize(record[key], `${path}.${key}`)]),
    );
  }
  throw new Error(`${path}: ${typeof value} values cannot be represented in JSON`);
}

export function canonicalJson(value: unknown): string {
  return `${stringifyLossless(normalize(value, "$"), 2)}\n`;
}
