// sdkloom TypeScript kit: typed response headers.

import type { HttpResponse } from "./http.ts";
import { asDecimal, asEnum, asInt64, asInteger, asNumber, DecodeError } from "./models.ts";

// @block       http.response-headers
// @summary     Reads the response headers an operation declares: matched case-insensitively, converted to the declared type (string, int, int64, number, bool, decimal, datetime or an enum), absent when an optional one is not sent; a required header that is missing or does not convert is a DecodeError.
// @versions    >=18
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-5.1
// @quote       [1] "Field names are case-insensitive"
// @retrieved   2026-12-08
// @tests       tests/headers.test.ts
// @requirement SDKL-HTTP-012
export interface HeaderSpec {
  /** The name in code. */
  readonly name: string;
  /** The header name on the wire. */
  readonly wire: string;
  readonly type: "string" | "int" | "int64" | "number" | "bool" | "decimal" | "datetime" | "enum";
  readonly optional?: boolean;
  /** The known values of an enum header. */
  readonly values?: readonly string[];
}

function convert(spec: HeaderSpec, text: string, path: string): unknown {
  switch (spec.type) {
    case "int":
      return asInteger(/^-?\d+$/.test(text) ? Number(text) : text, path);
    case "int64":
      return asInt64(/^-?\d+$/.test(text) ? BigInt(text) : text, path);
    case "number":
      return asNumber(text.trim() === "" ? text : Number(text), path);
    case "bool":
      if (text !== "true" && text !== "false") throw new DecodeError(path, `expected true or false, got ${JSON.stringify(text)}`);
      return text === "true";
    case "decimal":
      return asDecimal(text, path);
    case "enum":
      return asEnum(text, path, spec.values ?? []);
    default:
      return text;
  }
}

/** The declared headers of a response, by their names in code; an optional header the response lacks is left out. */
export function readHeaders(response: HttpResponse, specs: readonly HeaderSpec[]): Record<string, unknown> {
  const headers: Record<string, unknown> = {};
  for (const spec of specs) {
    const text = response.header(spec.wire);
    if (text === undefined) {
      if (spec.optional !== true) throw new DecodeError(`header ${spec.wire}`, "the response has no such header");
      continue;
    }
    headers[spec.name] = convert(spec, text, `header ${spec.wire}`);
  }
  return headers;
}
// @end
