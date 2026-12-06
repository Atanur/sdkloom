// sdkloom TypeScript kit: iterating over every item of a paginated operation.

import { ArgumentError } from "./http.ts";
import { resolveUrl } from "./client.ts";

// @block       pagination.iterate
// @summary     Walks the pages of a paginated operation lazily: fetches a page, yields its items, asks for the next call's parameters (undefined ends), so callers write one for await loop.
// @versions    >=18
// @source      [1] https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Statements/async_function*
// @quote       [1] "The async function* declaration creates a binding of a new async generator function to a given name."
// @retrieved   2026-12-05
// @tests       tests/pagination.test.ts
// @requirement SDKL-PAGE-001

/** The parameters of the next call, or undefined after the last page. */
export type NextPage<P, R, T> = (params: P, page: R, items: readonly T[]) => P | undefined;

/** Every item of every page, fetched one page at a time as the caller iterates. */
export async function* paginate<P, R, T>(first: P, fetch: (params: P) => Promise<R>, items: (page: R) => readonly T[], next: NextPage<P, R, T>): AsyncGenerator<T, void, undefined> {
  let params: P | undefined = first;
  while (params !== undefined) {
    const page = await fetch(params);
    const found = items(page);
    yield* found;
    params = next(params, page, found);
  }
}
// @end

// @block       pagination.link
// @summary     Finds the next page's URL in a Link header (RFC 8288): splits link-values at commas outside <...>, reads the rel parameter (quoted or not, several relation types allowed, compared case-insensitively) and returns the target of rel="next"; resolves it against the base URL, refusing an origin other than the base's unless allow-listed.
// @versions    >=18
// @source      [1] https://www.rfc-editor.org/rfc/rfc8288#section-3
// @quote       [1] "The Link header field provides a means for serialising one or more links into HTTP headers."
// @quote       [1] "The rel parameter can, however, contain multiple link relation types."
// @quote       [1] "MUST be compared character by character in a case-insensitive fashion."
// @source      [2] https://developer.mozilla.org/en-US/docs/Web/API/URL/origin
// @quote       [2] "For URLs using the ftp:, http:, https:, ws:, and wss: schemes, the protocol followed by //, followed by the host. Same as host, the port is only included if it's not the default for the protocol."
// @retrieved   2026-12-06
// @tests       tests/pagination.test.ts
// @requirement SDKL-PAGE-001

/** The URL of the link with relation type "next" in a Link header, or undefined. */
export function nextLink(header: string | undefined): string | undefined {
  if (header === undefined) return undefined;
  for (const value of header.match(/<[^>]*>[^,]*/g) ?? []) {
    const target = value.slice(1, value.indexOf(">"));
    const params = value.slice(value.indexOf(">") + 1).split(";");
    for (const param of params) {
      const [name, raw] = param.split("=").map((part) => part.trim());
      if (name?.toLowerCase() !== "rel" || raw === undefined) continue;
      const types = raw.replace(/^"|"$/g, "").toLowerCase().split(/\s+/);
      if (types.includes("next")) return target;
      break;
    }
  }
  return undefined;
}

/** A URL's origin (scheme://host[:port], default port omitted), or undefined when it is not an absolute http(s) URL. */
export function httpOrigin(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    return parsed.origin;
  } catch {
    return undefined;
  }
}

/**
 * The next page's URL, resolved against the base URL. A URL on another origin, or one that changes the scheme, is
 * refused with an ArgumentError unless its origin is in allowedOrigins: a Link header from a proxy or a compromised
 * server must not carry the request's credentials anywhere else.
 */
export function resolvePageUrl(base: string, target: string, allowedOrigins: readonly string[] = []): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) && !/^https?:/i.test(target)) {
    throw new ArgumentError(`pagination URL ${JSON.stringify(target)} is not an absolute http(s) URL`);
  }
  const resolved = resolveUrl(base, target);
  const origin = httpOrigin(resolved);
  if (origin === undefined) throw new ArgumentError(`pagination URL ${JSON.stringify(target)} is not an absolute http(s) URL`);
  const baseOrigin = httpOrigin(base);
  if (baseOrigin === undefined) throw new ArgumentError(`base URL ${JSON.stringify(base)} is not an absolute http(s) URL`);
  if (origin !== baseOrigin && !allowedOrigins.some((entry) => httpOrigin(entry) === origin)) {
    throw new ArgumentError(`pagination URL ${resolved} is on ${origin}; add ${origin} to allowedPaginationOrigins to follow it`);
  }
  return resolved;
}
// @end
