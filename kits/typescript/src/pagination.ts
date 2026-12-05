// sdkloom TypeScript kit: iterating over every item of a paginated operation.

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
// @summary     Finds the next page's URL in a Link header (RFC 8288): splits link-values at commas outside <...>, reads the rel parameter (quoted or not, several relation types allowed, compared case-insensitively) and returns the target of rel="next".
// @versions    >=18
// @source      [1] https://www.rfc-editor.org/rfc/rfc8288#section-3
// @quote       [1] "The Link header field provides a means for serialising one or more links into HTTP headers."
// @quote       [1] "The rel parameter can, however, contain multiple link relation types."
// @quote       [1] "MUST be compared character by character in a case-insensitive fashion."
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
// @end
