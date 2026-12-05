import { test } from "node:test";
import assert from "node:assert/strict";
import { pageText, verifySources } from "../src/index.ts";
import { parseBlocks } from "../src/index.ts";

const KIT = [
  "# @block       http.request",
  "# @summary     A request.",
  "# @versions    >=3.8",
  "# @source      [1] https://docs.example.org/http.html#request",
  '# @quote       [1] "Field names are case-insensitive"',
  "# @source      [2] https://docs.example.org/gone.html",
  '# @quote       [2] "This page moved."',
  "# @source      [3] https://docs.example.org/http.html",
  '# @quote       [3] "a quote that is not on the page"',
  "# @retrieved   2026-12-05",
  "# @tests       tests/test_http.py",
  "# @requirement SDKL-HTTP-001",
  "x = 1",
  "# @end",
].join("\n");

test("page text drops markup and scripts, decodes entities and collapses whitespace", () => {
  assert.equal(pageText("<p>Field&nbsp;names <em>are</em>\n  case&#45;insensitive &amp; &#x201C;ok&#8221;</p><script>var x = '<p>no</p>';</script><style>p{}</style>"), "Field names are case-insensitive & “ok”");
});

test("every quote is looked up on its page; each page is fetched once", async () => {
  const fetched: string[] = [];
  const pages: Record<string, string> = { "https://docs.example.org/http.html": "<h1>HTTP</h1><p>Field names are\n   case-insensitive.</p>" };
  const { blocks } = parseBlocks(KIT, { commentPrefix: "#", file: "src/http.py" });
  const results = await verifySources(blocks, async (url) => {
    fetched.push(url);
    const page = pages[url];
    if (page === undefined) throw new Error("HTTP 404");
    return page;
  });

  assert.deepEqual(fetched, ["https://docs.example.org/http.html", "https://docs.example.org/gone.html"]);
  assert.deepEqual(
    results.map((result) => `${result.block} [${result.index}] ${result.status}${result.detail === undefined ? "" : `: ${result.detail}`}`),
    ["http.request [1] found", "http.request [2] unreachable: HTTP 404", "http.request [3] missing"],
  );
});
