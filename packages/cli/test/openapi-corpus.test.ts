// The offline OpenAPI corpus: every document imports and builds for all six languages, or is reported unsupported with a
// reproduction; none crashes the check.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compareWithManifest, renderCorpus, runCorpus, type CorpusReport } from "../src/openapi-corpus.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
const CORPUS = join(REPO, "examples", "openapi-corpus");

test("the corpus documents keep the status expected.json records", async () => {
  const report = await runCorpus(join(CORPUS, "specs"));
  const manifest = JSON.parse(readFileSync(join(CORPUS, "expected.json"), "utf8")) as Record<string, string>;

  assert.deepEqual(compareWithManifest(report, manifest), []);
  assert.ok(report.counts.buildable >= 1 && report.counts.lossy >= 1 && report.counts.unsupported >= 1);
});

test("an unsupported document has a reproduction, and a lossy one names its diagnostics", async () => {
  const report = await runCorpus(join(CORPUS, "specs"));

  const swagger = report.entries.find((entry) => entry.name === "unsupported-swagger2");
  assert.match(swagger?.unsupported?.error ?? "", /only OpenAPI 3\.0 and 3\.1/);
  assert.equal(swagger?.unsupported?.reproduce, "sdkloom import openapi unsupported-swagger2.json");
  assert.match(report.entries.find((entry) => entry.name === "unsupported-yaml")?.unsupported?.error ?? "", /YAML is not supported/);
  const stripe = report.entries.find((entry) => entry.name === "stripe-like");
  assert.equal(stripe?.status, "lossy");
  assert.ok(stripe?.diagnostics.some((item) => item.code === "parameter-type-approximated" && item.lossy));
  assert.ok(stripe?.diagnostics.every((item) => item.count > 0));
});

test("the corpus never throws: a document that is not JSON, not an object or cannot build is an entry", async () => {
  mkdirSync(join(REPO, ".tmp"), { recursive: true });
  const dir = mkdtempSync(join(REPO, ".tmp", "corpus-test-"));
  try {
    writeFileSync(join(dir, "broken.json"), "{ nope");
    writeFileSync(join(dir, "array.json"), "[]");
    writeFileSync(join(dir, "badpath.json"), JSON.stringify({ openapi: "3.0.3", info: { title: "x" }, servers: [{ url: "https://a.test" }], paths: { things: { get: { operationId: "g", responses: {} } } } }));
    writeFileSync(join(dir, "readme.txt"), "not a document");

    const report = await runCorpus(dir);

    assert.deepEqual(report.entries.map((entry) => [entry.name, entry.status]), [["array", "unsupported"], ["badpath", "unsupported"], ["broken", "unsupported"]]);
    assert.match(report.entries[1]?.unsupported?.error ?? "", /does not build/);
    assert.equal(report.counts.unsupported, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the report and the manifest comparison say what changed", () => {
  const report: CorpusReport = {
    entries: [
      { name: "a", status: "buildable", operations: 2, models: 1, diagnostics: [{ code: "relative-server", count: 1, lossy: false }] },
      { name: "b", status: "lossy", operations: 1, models: 0, diagnostics: [{ code: "free-form-object", count: 3, lossy: true }] },
      { name: "c", status: "unsupported", diagnostics: [], unsupported: { error: "nope", reproduce: "sdkloom import openapi c.json" } },
    ],
    counts: { buildable: 1, lossy: 1, unsupported: 1 },
  };

  const text = renderCorpus(report);

  assert.match(text, /buildable {3}a \(2 operations, 1 types\)\n {4}note {2}relative-server ×1/);
  assert.match(text, /lossy {7}b \(1 operations, 0 types\)\n {4}lossy free-form-object ×3/);
  assert.match(text, /unsupported c\n {4}nope\n {4}reproduce: sdkloom import openapi c\.json/);
  assert.match(text, /3 documents: 1 buildable, 1 lossy, 1 unsupported/);
  assert.deepEqual(compareWithManifest(report, { a: "buildable", b: "buildable", d: "lossy" }), ["b: expected buildable, got lossy", "c: expected an entry in the manifest, got unsupported", "d: in the manifest but not in the corpus"]);
});
