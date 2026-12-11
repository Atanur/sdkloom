// Machine-readable import diagnostics: every thing the importer could not carry over exactly, with a stable code, where it
// was found, whether information was lost, what to do about it, and the source fragment it concerns.

import type { Json } from "./schemas.ts";

/** Bumped when the shape of the diagnostics report changes. */
export const DIAGNOSTICS_SCHEMA_VERSION = 1;

interface CodeInfo {
  /** An omitted or approximated construct: the definition does not describe the API as the document does. */
  readonly lossy: boolean;
  /** What the author can do about it. */
  readonly suggestion: string;
}

/** Every diagnostic code the importer emits. */
const CODES = {
  "no-servers": { lossy: false, suggestion: "set the real base URL in the generated definition" },
  "relative-server": { lossy: false, suggestion: "set the real host in the generated definition" },
  "security-scheme-unsupported": { lossy: false, suggestion: "write a middleware for this scheme" },
  "parameter-unresolved": { lossy: true, suggestion: "fix the $ref in the OpenAPI document" },
  "path-parameter-undeclared": { lossy: false, suggestion: "declare the path parameter in the OpenAPI document" },
  "cookie-parameter": { lossy: true, suggestion: "send the cookie from a middleware" },
  "body-raw-bytes": { lossy: true, suggestion: "encode the body yourself or use a middleware" },
  "method-unsupported": { lossy: true, suggestion: "sdkloom has no operation for this HTTP method; leave it out or call it through a middleware" },
  "schema-missing": { lossy: true, suggestion: "a missing schema allows any JSON value, so it is t.unknown(); give it a type in the OpenAPI document" },
  "enum-non-string": { lossy: true, suggestion: "only string enums are supported; the values that are not strings were left out (the base type when none was left)" },
  "enum-value-dropped": { lossy: false, suggestion: "an empty or repeated enum value was left out; decoding keeps a value the enum does not list, so the SDK still reads it" },
  "nullable-dropped": { lossy: true, suggestion: "sdkloom allows null in model fields and operation results only; a null here fails to decode, so make the schema non-nullable or accept the difference" },
  "parameter-type-approximated": { lossy: true, suggestion: "a query, path or header parameter is a single value or a list of single values; the parameter is a string you encode yourself" },
  "parameter-style-unsupported": { lossy: true, suggestion: "sdkloom sends a list as repeated query parameters (form, explode); the parameter is a string you encode in the style the document names" },
  "parameter-expanded": { lossy: false, suggestion: "an object parameter is sent as one query parameter per property, as its style says; each property is a parameter of its own" },
  "binary-in-model": { lossy: true, suggestion: "send files as multipart instead of inside a model" },
  "unsupported-type": { lossy: true, suggestion: "use a type sdkloom supports (string, integer, number, boolean, array, object)" },
  "ref-external": { lossy: true, suggestion: "bundle the external reference into components/schemas" },
  "ref-missing": { lossy: true, suggestion: "fix the $ref in the OpenAPI document" },
  "recursive-schema": { lossy: true, suggestion: "a schema may refer to itself (it becomes a t.lazy() reference), but not through required, non-null properties all the way round, since no finite value would exist; make one property of the cycle optional or nullable in the OpenAPI document. The reference that closed the cycle became a map of strings" },
  "union-approximated": { lossy: true, suggestion: "add a discriminator to the oneOf/anyOf, or make the options distinguishable (different JSON kinds, or models whose required property sets differ and none is contained in a later one), or accept the approximation" },
  "union-variant-not-ref": { lossy: true, suggestion: "make each union variant a component schema ($ref)" },
  "multiple-types": { lossy: true, suggestion: "a schema with several types is read as its first; split it into a oneOf of the types" },
  "response-ignored": { lossy: true, suggestion: "only the first 2xx response and explicit 4xx/5xx statuses are used; describe the others by hand if the SDK needs them" },
  "error-range-generic": { lossy: false, suggestion: "a default or 4XX/5XX response has no status to name an error after; such statuses reach the caller as an ApiError with the status, the decoded body and the request id" },
  "error-range-body-dropped": { lossy: true, suggestion: "a default or 4XX/5XX response describes a JSON body, but no status names an error to type it with; the caller gets the generic ApiError with the body decoded untyped. Add the status the API really sends to the operation's errors if the typed body matters" },
  "webhooks-ignored": { lossy: true, suggestion: "the payload types are imported as models and listed in a comment; add webhook({ payload, signature: hmacSignature(...) }) with the way the API signs its requests, which the document does not say" },
  "callbacks-ignored": { lossy: true, suggestion: "sdkloom describes calls a client makes; callbacks are not part of the SDK" },
  "schema-keyword-ignored": { lossy: true, suggestion: "the keyword has no sdkloom type; the schema was imported without it" },
  "allof-first-part": { lossy: true, suggestion: "give a part of the allOf its properties" },
  "overlay-unused": { lossy: false, suggestion: "the overlay names something the document no longer has; rename or remove the entry" },
  "overlay-field-ref": { lossy: false, suggestion: "a field of a $ref type has no description of its own; document the referenced model instead" },
  "int64-as-int": { lossy: false, suggestion: "change ids and counters that can exceed 2^53 to t.int64()" },
} as const satisfies Readonly<Record<string, CodeInfo>>;

export type DiagnosticCode = keyof typeof CODES;

export interface Diagnostic {
  readonly code: DiagnosticCode;
  readonly severity: "warning";
  /** True when the definition omits or approximates something in the document; --strict fails on these. */
  readonly lossy: boolean;
  /** An overlay `acknowledge` entry accepted this diagnostic: it no longer fails --strict. */
  readonly acknowledged: boolean;
  /** Where: an operation name or `METHOD /path`, or the name of the schema the importer was reading. */
  readonly location: string;
  readonly message: string;
  readonly suggestion: string;
  /** The part of the OpenAPI document this is about, kept so it can be reviewed or re-added by hand. */
  readonly fragment?: Json;
}

/** Collects diagnostics while an import runs. */
export class Diagnostics {
  readonly list: Diagnostic[] = [];

  add(code: DiagnosticCode, location: string, message: string, fragment?: Json): void {
    // A schema that is typed for every place it is used reports once.
    if (this.list.some((existing) => existing.code === code && existing.location === location && existing.message === message)) return;
    const info: CodeInfo = CODES[code];
    this.list.push({
      code,
      severity: "warning",
      lossy: info.lossy,
      acknowledged: false,
      location,
      message,
      suggestion: info.suggestion,
      ...(fragment === undefined ? {} : { fragment }),
    });
  }
}

/** Marks diagnostics accepted by `acknowledge` entries: a code ("cookie-parameter") or a code and location ("cookie-parameter:getPet"). */
export function acknowledge(diagnostics: readonly Diagnostic[], accepted: readonly string[]): readonly Diagnostic[] {
  if (accepted.length === 0) return diagnostics;
  return diagnostics.map((diagnostic) => (accepted.includes(diagnostic.code) || accepted.includes(`${diagnostic.code}:${diagnostic.location}`) ? { ...diagnostic, acknowledged: true } : diagnostic));
}

/** The diagnostics that make --strict fail: lossy and not acknowledged. */
export function blocking(diagnostics: readonly Diagnostic[]): readonly Diagnostic[] {
  return diagnostics.filter((diagnostic) => diagnostic.lossy && !diagnostic.acknowledged);
}

const FRAGMENT_LINES = 24;

const isOpen = (diagnostic: Diagnostic): boolean => diagnostic.lossy && !diagnostic.acknowledged;

/** A Markdown review checklist: one box per diagnostic, open lossy ones first, each with its source fragment. */
export function checklist(input: string, diagnostics: readonly Diagnostic[]): string {
  const ordered = [...diagnostics].sort((a, b) => Number(isOpen(b)) - Number(isOpen(a)) || a.code.localeCompare(b.code) || a.location.localeCompare(b.location));
  const lines = [`# Review checklist: ${input}`, "", `${ordered.length} item${ordered.length === 1 ? "" : "s"} to review after \`sdkloom import openapi\`. Lossy items describe the API differently from the document.`, ""];
  for (const diagnostic of ordered) {
    const tag = diagnostic.acknowledged ? "acknowledged" : diagnostic.lossy ? "lossy" : "note";
    lines.push(`- [${diagnostic.acknowledged ? "x" : " "}] **${diagnostic.code}** (${tag}) \`${diagnostic.location}\`: ${diagnostic.message}`);
    lines.push(`  - Fix: ${diagnostic.suggestion}`);
    if (diagnostic.fragment !== undefined) {
      const fragment = JSON.stringify(diagnostic.fragment, null, 2).split("\n");
      const shown = fragment.length > FRAGMENT_LINES ? [...fragment.slice(0, FRAGMENT_LINES), "…"] : fragment;
      lines.push("  - Source fragment:", "", "    ```json", ...shown.map((line) => `    ${line}`), "    ```", "");
    }
  }
  if (ordered.length === 0) lines.push("Nothing to review: the whole document was carried over.");
  return `${lines.join("\n")}\n`;
}
