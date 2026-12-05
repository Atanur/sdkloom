// The public surface of an SDK, written to api.json and compared between versions.

import type { Ir } from "./ir.ts";

const DOCUMENTATION = new Set(["doc"]);

function strip(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(strip);
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !DOCUMENTATION.has(key))
        .map(([key, item]) => [key, strip(item)]),
    );
  }
  return value;
}

/** Everything callers depend on. Documentation is left out, so editing docs is not an API change. */
export function apiSurface(ir: Ir): unknown {
  return strip(ir);
}
