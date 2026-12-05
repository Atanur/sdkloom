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
