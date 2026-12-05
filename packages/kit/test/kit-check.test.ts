import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBlocks } from "../src/block-parser.ts";
import { checkKit, type CheckOptions, type KitManifest } from "../src/kit-check.ts";

// Fixtures use example.org domains on purpose: they are synthetic and are not real citations.

const MANIFEST: KitManifest = { name: "python", language: "python", version: "0.1.0", supports: ">=2.7" };

const OPTIONS: CheckOptions = {
  allowedSources: ["docs.example.org", "spec.example.org/rfc"],
  testExists: (ref) => ref.startsWith("tests/"),
  requiredIds: ["http.send"],
};

interface Fields {
  readonly id?: string;
  readonly summary?: string | null;
  readonly versions?: string | null;
  readonly sources?: readonly string[];
  readonly quotes?: readonly string[];
  readonly retrieved?: string | null;
  readonly tests?: readonly string[];
  readonly requirements?: readonly string[];
}

function block(fields: Fields = {}): string {
  const single = (tag: string, value: string | null | undefined, fallback: string): string[] => {
    if (value === null) return [];
    return [`# @${tag} ${value ?? fallback}`];
  };
  return [
    `# @block ${fields.id ?? "http.send"}`,
    ...single("summary", fields.summary, "Sends a request."),
    ...single("versions", fields.versions, ">=2.7"),
    ...(fields.sources ?? ["[1] https://docs.example.org/http"]).map((value) => `# @source ${value}`),
    ...(fields.quotes ?? ['[1] "Open the URL."']).map((value) => `# @quote ${value}`),
    ...single("retrieved", fields.retrieved, "2026-12-05"),
    ...(fields.tests ?? ["tests/test_http.py::SendTests"]).map((value) => `# @tests ${value}`),
    ...(fields.requirements ?? ["SDKL-HTTP-001"]).map((value) => `# @requirement ${value}`),
    "x = 1",
    "# @end",
  ].join("\n");
}

function check(...texts: string[]) {
  const parsed = parseBlocks(texts.join("\n\n"), { commentPrefix: "#", file: "http.py" });
  assert.deepEqual(parsed.errors, []);
  return checkKit(MANIFEST, parsed.blocks, OPTIONS);
}

function codes(...texts: string[]): string[] {
  return check(...texts).map((issue) => issue.code);
}

test("a complete kit has no issues", () => {
  assert.deepEqual(check(block({ versions: ">=2.7 <3" }), block({ versions: ">=3" })), []);
});

test("KIT001 reports each missing required field", () => {
  const issues = check(block({ summary: null, retrieved: null, sources: [], quotes: [], tests: [], requirements: [] }));

  assert.deepEqual(
    issues.map((issue) => issue.message),
    [
      "http.send: missing @summary",
      "http.send: missing @source",
      "http.send: missing @retrieved",
      "http.send: missing @tests",
      "http.send: missing @requirement",
    ],
  );
  assert.ok(issues.every((issue) => issue.code === "KIT001"));
});

test("KIT001 reports a missing @versions and skips range checks for that block", () => {
  assert.deepEqual(codes(block({ versions: null })), ["KIT001", "KIT009"]);
});

test("KIT002 reports an invalid version range", () => {
  assert.deepEqual(codes(block({ versions: "<=3" })), ["KIT002", "KIT009"]);
});

test("KIT003 rejects a source outside the allowed list", () => {
  assert.deepEqual(codes(block({ sources: ["[1] https://blog.example.com/post"] })), ["KIT003"]);
});

test("KIT003 honours path-prefixed allowances", () => {
  assert.deepEqual(codes(block({ sources: ["[1] https://spec.example.org/rfc/9110"] })), []);
  assert.deepEqual(codes(block({ sources: ["[1] https://spec.example.org/other"] })), ["KIT003"]);
  assert.deepEqual(codes(block({ sources: ["[1] https://spec.example.org/rfcx"] })), ["KIT003"]);
});

test("KIT003 accepts subdomains of an allowed domain", () => {
  assert.deepEqual(codes(block({ sources: ["[1] https://api.docs.example.org/http"] })), []);
});

test("KIT012 rejects a source that is not an https URL", () => {
  assert.deepEqual(codes(block({ sources: ["[1] http://docs.example.org/http"] })), ["KIT012"]);
  assert.deepEqual(codes(block({ sources: ["[1] not a url"] })), ["KIT012"]);
});

test("KIT004 reports a source without a quote", () => {
  const text = block({ sources: ["[1] https://docs.example.org/a", "[2] https://docs.example.org/b"] });
  assert.deepEqual(codes(text), ["KIT004"]);
});

test("KIT005 reports a quote that points to an unknown source", () => {
  assert.deepEqual(codes(block({ quotes: ['[1] "ok"', '[3] "orphan"'] })), ["KIT005"]);
});

test("KIT011 reports a duplicated source index", () => {
  const text = block({ sources: ["[1] https://docs.example.org/a", "[1] https://docs.example.org/b"] });
  assert.deepEqual(codes(text), ["KIT011"]);
});

test("KIT006 reports an invalid retrieved date", () => {
  assert.deepEqual(codes(block({ retrieved: "2026-13-40" })), ["KIT006"]);
  assert.deepEqual(codes(block({ retrieved: "05.12.2026" })), ["KIT006"]);
  assert.deepEqual(codes(block({ retrieved: "2026-02-30" })), ["KIT006"]);
});

test("KIT007 reports a test reference that does not exist", () => {
  assert.deepEqual(codes(block({ tests: ["missing/test_http.py"] })), ["KIT007"]);
});

test("KIT008 reports overlapping ranges for the same id", () => {
  const issues = check(block({ versions: ">=2.7 <3.1" }), block({ versions: ">=3" }));

  assert.deepEqual(
    issues.map((issue) => issue.code),
    ["KIT008"],
  );
  assert.match(issues[0]?.message ?? "", /http\.send: >=2\.7 <3\.1 overlaps >=3/);
});

test("KIT009 reports versions of the kit that no block covers", () => {
  const issues = check(block({ versions: ">=2.7 <3" }), block({ versions: ">=3.4" }));

  assert.deepEqual(
    issues.map((issue) => issue.message),
    ["http.send: no block covers >=3 <3.4"],
  );
});

test("KIT010 reports a required id that the kit does not provide", () => {
  const issues = check(block({ id: "json.decode" }));

  assert.deepEqual(
    issues.map((issue) => `${issue.code} ${issue.message}`),
    ["KIT010 required block http.send is missing"],
  );
});

test("KIT013 reports an invalid supported range in the manifest", () => {
  const parsed = parseBlocks(block(), { commentPrefix: "#", file: "http.py" });
  const issues = checkKit({ ...MANIFEST, supports: "nope" }, parsed.blocks, OPTIONS);

  assert.deepEqual(
    issues.map((issue) => issue.code),
    ["KIT013"],
  );
});

test("issues are sorted by file, line and code", () => {
  const first = parseBlocks(block({ summary: null }), { commentPrefix: "#", file: "b.py" }).blocks;
  const second = parseBlocks(block({ id: "json.decode", tests: ["nope"] }), { commentPrefix: "#", file: "a.py" }).blocks;
  const issues = checkKit(MANIFEST, [...first, ...second], OPTIONS);

  assert.deepEqual(
    issues.map((issue) => `${issue.file}:${issue.line}:${issue.code}`),
    ["a.py:1:KIT007", "b.py:1:KIT001"],
  );
});
