// sdkloom TypeScript kit: application/x-www-form-urlencoded request bodies.

import { ArgumentError } from "./http.ts";

// @block       http.form
// @summary     Encodes a model's wire value as an application/x-www-form-urlencoded body: fields sorted by name, each as name=value percent-encoded like a query string, a list repeating its name, absent and null fields left out.
// @versions    >=18
// @source      [1] https://url.spec.whatwg.org/#concept-urlencoded-serializer
// @quote       [1] "The application/x-www-form-urlencoded serializer, given tuples (a list of name-value tuples) and encoding (an encoding) with default UTF-8, runs these steps."
// @source      [2] https://developer.mozilla.org/en-US/docs/Web/API/URLSearchParams
// @quote       [2] "The URLSearchParams interface defines utility methods to work with the query string of a URL."
// @retrieved   2026-12-08
// @tests       tests/form.test.ts
// @requirement SDKL-HTTP-007
export const FORM_TYPE = "application/x-www-form-urlencoded";

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function text(name: string, value: unknown): string {
  if (typeof value === "string" || typeof value === "number" || typeof value === "bigint" || typeof value === "boolean") return String(value);
  throw new ArgumentError(`form field ${name} must be text, a number, a bool or a list of them`);
}

/** The form body for `value`, an object of the JSON a model is sent as (fields under their wire names). */
export function encodeForm(value: unknown): { readonly content: Uint8Array; readonly type: string } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new ArgumentError("a form body must be an object");
  const search = new URLSearchParams();
  for (const [name, field] of Object.entries(value).sort(([a], [b]) => compare(a, b))) {
    if (field === undefined || field === null) continue;
    const items: readonly unknown[] = Array.isArray(field) ? field : [field];
    items.forEach((item) => search.append(name, text(name, item)));
  }
  return { content: new TextEncoder().encode(search.toString()), type: FORM_TYPE };
}
// @end
