// The publish ledger: reading, recording, and the command that finishes a partial release.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EMPTY_STATE, nextCommand, publishedEntry, readState, withEntry, writeState, type PublishEntry } from "../src/publish-state.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const root = mkdtempSync(join(REPO, ".tmp", "publish-state-"));
after(() => rmSync(root, { recursive: true, force: true }));

const published: PublishEntry = { status: "published", registry: "https://registry.example.test", sha256: "ab", at: "2026-12-07T10:00:00.000Z", result: "https://registry.example.test/pkg" };
const failed: PublishEntry = { status: "failed", registry: "https://registry.example.test", sha256: "cd", at: "2026-12-07T10:00:01.000Z", error: "HTTP 500" };

test("a missing ledger is empty", () => {
  assert.deepEqual(readState(join(root, "absent.json")), EMPTY_STATE);
});

test("withEntry returns a new ledger and leaves the old one alone", () => {
  const first = withEntry(EMPTY_STATE, "1.0.0", "typescript", published);
  const second = withEntry(first, "1.0.0", "python", failed);
  const third = withEntry(second, "1.0.1", "typescript", published);

  assert.deepEqual(EMPTY_STATE.releases, {});
  assert.deepEqual(Object.keys(first.releases["1.0.0"] ?? {}), ["typescript"]);
  assert.deepEqual(Object.keys(second.releases["1.0.0"] ?? {}), ["typescript", "python"]);
  assert.deepEqual(Object.keys(third.releases), ["1.0.0", "1.0.1"]);
});

test("a ledger survives a write and a read, and writing leaves no temporary file", () => {
  const path = join(root, "dist", "ledger.json");
  const state = withEntry(withEntry(EMPTY_STATE, "1.0.0", "typescript", published), "1.0.0", "python", failed);

  writeState(path, state);

  assert.deepEqual(readState(path), state);
  assert.equal(existsSync(`${path}.tmp`), false);
});

test("publishedEntry only counts a published entry on the same registry and version", () => {
  const state = withEntry(withEntry(EMPTY_STATE, "1.0.0", "typescript", published), "1.0.0", "python", failed);

  assert.equal(publishedEntry(state, "1.0.0", "typescript", published.registry), published);
  assert.equal(publishedEntry(state, "1.0.0", "typescript", "https://other.example.test"), undefined);
  assert.equal(publishedEntry(state, "1.0.1", "typescript", published.registry), undefined);
  assert.equal(publishedEntry(state, "1.0.0", "python", failed.registry), undefined);
  assert.equal(publishedEntry(state, "1.0.0", "java", failed.registry), undefined);
});

test("a damaged ledger is an error, not an empty one", () => {
  const cases: [string, string, RegExp][] = [
    ["not-json.json", "{oops", /not valid JSON/],
    ["wrong-schema.json", '{"schema":2,"releases":{}}', /not a sdkloom publish ledger/],
    ["bad-entry.json", '{"schema":1,"releases":{"1.0.0":{"typescript":{"status":"done"}}}}', /not a sdkloom publish ledger/],
    ["array.json", "[]", /not a sdkloom publish ledger/],
    ["null.json", "null", /not a sdkloom publish ledger/],
  ];
  for (const [file, text, message] of cases) {
    const path = join(root, file);
    writeFileSync(path, text);
    assert.throws(() => readState(path), message, file);
  }
  assert.equal(readFileSync(join(root, "not-json.json"), "utf8"), "{oops");
});

test("nextCommand names exactly the targets to retry", () => {
  assert.equal(nextCommand(["python"]), "sdkloom publish --yes --target python");
  assert.equal(nextCommand(["python", "java-jdk8"]), "sdkloom publish --yes --target python --target java-jdk8");
});

test("in a workspace the retry command names the SDK, to run from the workspace root", () => {
  assert.equal(nextCommand(["python"], "pets"), "sdkloom publish --yes --sdk pets --target python");
});
