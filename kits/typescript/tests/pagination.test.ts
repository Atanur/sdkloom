// @requirement SDKL-PAGE-001
import { test } from "node:test";
import assert from "node:assert/strict";
import { paginate } from "../src/pagination.ts";

interface Page {
  readonly items: readonly number[];
  readonly next?: string;
}

const PAGES: Readonly<Record<string, Page>> = { "": { items: [1, 2], next: "b" }, b: { items: [3], next: "c" }, c: { items: [] } };

test("yields every item, page by page, until next returns undefined", async () => {
  const fetched: string[] = [];
  const items: number[] = [];
  const pages = paginate(
    { cursor: "" },
    async (params) => {
      fetched.push(params.cursor);
      return PAGES[params.cursor] ?? { items: [] };
    },
    (page) => page.items,
    (params, page) => (page.next === undefined ? undefined : { ...params, cursor: page.next }),
  );
  for await (const item of pages) items.push(item);

  assert.deepEqual(items, [1, 2, 3]);
  assert.deepEqual(fetched, ["", "b", "c"]);
});

test("fetches lazily: nothing before the first item is asked for, and stopping early stops fetching", async () => {
  let calls = 0;
  const pages = paginate(
    0,
    async (offset) => {
      calls += 1;
      return [offset, offset + 1];
    },
    (page) => page,
    (offset, _page, items) => offset + items.length,
  );
  assert.equal(calls, 0);
  for await (const item of pages) if (item === 2) break;
  assert.equal(calls, 2);
});

test("an error fetching a page ends the iteration with that error", async () => {
  const pages = paginate(
    1,
    async (page) => {
      if (page === 2) throw new Error("page 2 failed");
      return [page];
    },
    (page) => page,
    (page) => page + 1,
  );
  const seen: number[] = [];
  await assert.rejects(async () => {
    for await (const item of pages) seen.push(item);
  }, /page 2 failed/);
  assert.deepEqual(seen, [1]);
});

test("nextLink reads rel=next from a Link header, quoted or not, among several relation types, in any case", async () => {
  const { nextLink } = await import("../src/pagination.ts");
  const { resolveUrl } = await import("../src/client.ts");

  assert.equal(nextLink('<https://a.test/x?page=2&s=a,b>; rel="next", <https://a.test/x?page=9>; rel="last"'), "https://a.test/x?page=2&s=a,b");
  assert.equal(nextLink('<https://a.test/x?page=1>; rel="prev first", <https://a.test/x?page=3>; REL="Next last"'), "https://a.test/x?page=3");
  assert.equal(nextLink("</x?page=4>; title=more; rel=next"), "/x?page=4");
  assert.equal(nextLink('<https://a.test/x?page=1>; rel="prev"'), undefined);
  assert.equal(nextLink(undefined), undefined);
  assert.equal(resolveUrl("https://a.test/v1/", "/v1/x?page=2"), "https://a.test/v1/x?page=2");
  assert.equal(resolveUrl("https://a.test/v1", "x?page=2"), "https://a.test/v1/x?page=2");
  assert.equal(resolveUrl("https://a.test/v1", "https://b.test/y"), "https://b.test/y");
  assert.equal(resolveUrl("https://a.test/v1", "//b.test/y"), "https://b.test/y");
});

test("resolvePageUrl refuses another origin or a scheme change unless it is allow-listed", async () => {
  const { resolvePageUrl } = await import("../src/pagination.ts");

  assert.equal(resolvePageUrl("https://a.test/v1", "/v2?page=2"), "https://a.test/v2?page=2");
  assert.equal(resolvePageUrl("https://a.test/v1", "https://a.test/v2?page=2"), "https://a.test/v2?page=2");
  assert.equal(resolvePageUrl("https://a.test:443/v1", "https://a.test:443/v2"), "https://a.test:443/v2");
  assert.equal(resolvePageUrl("https://a.test", "https://b.test/y", ["https://b.test"]), "https://b.test/y");
  assert.throws(() => resolvePageUrl("https://a.test", "https://b.test/y"), /is on https:\/\/b\.test;/);
  assert.throws(() => resolvePageUrl("https://a.test", "http://a.test/y"), /is on http:\/\/a\.test;/);
  assert.throws(() => resolvePageUrl("https://a.test", "mailto:someone@example.com"), /not an absolute http\(s\) URL/);
});
