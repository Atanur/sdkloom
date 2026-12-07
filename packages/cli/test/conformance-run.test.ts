// The shared conformance suite (conformance/) and `sdkloom conformance run`: the real suite covers every behaviour the
// issue names, and the report names a skipped or unsupported target instead of letting it pass silently.
// Imported by: node --test (npm test). The projects below are throw-away files under <repo>/.tmp with synthetic data.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { run } from "../src/run.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const scratch = mkdtempSync(join(REPO, ".tmp", "conformance-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

interface Outcome {
  readonly code: number;
  readonly out: string;
  readonly err: string;
}

async function sdkloom(cwd: string, ...argv: string[]): Promise<Outcome> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, { cwd, out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

// ---- the real suite

const SUITE_CASES = join(REPO, "conformance", "cases");
const caseIds = readdirSync(SUITE_CASES)
  .filter((file) => file.endsWith(".json"))
  .map((file) => file.replace(/\.json$/, ""));

test("the shared suite validates and every case is listed", async () => {
  const result = await sdkloom(REPO, "conformance", "check");

  assert.equal(result.code, 0, result.out);
  const index = JSON.parse(readFileSync(join(REPO, "conformance", "index.json"), "utf8")) as { cases: string[] };
  assert.deepEqual([...index.cases].sort(), [...caseIds].sort());
  assert.ok(caseIds.length > 0, "the suite must not be empty");
});

const AREAS: readonly (readonly [string, RegExp])[] = [
  ["optional values", /^\d{4}-optional-/],
  ["nullable values", /^\d{4}-nullable-/],
  ["wire aliases", /^\d{4}-wire-alias/],
  ["path encoding", /^\d{4}-path-/],
  ["query serialization", /^\d{4}-query-/],
  ["paginated responses", /^\d{4}-pagination-/],
  ["a cursor in the request body", /^\d{4}-pagination-cursor-in-the-request-body/],
  ["waiting for long-running operations", /^\d{4}-wait-/],
  ["unknown error statuses", /^\d{4}-unknown-status-/],
  ["middleware", /^\d{4}-middleware-/],
  ["request serialization", /^\d{4}-(optional-field-not-set|nullable-null-is-sent|wire-aliases-are-sent)/],
  ["decoding", /^\d{4}-decode-/],
];

for (const [area, pattern] of AREAS) {
  test(`the shared suite covers ${area}`, () => {
    assert.ok(caseIds.some((id) => pattern.test(id)), `no case for ${area}`);
  });
}

test("the shared suite runs against all six language targets, in one project", () => {
  const config = readFileSync(join(REPO, "conformance", "sdkloom.config.ts"), "utf8");

  for (const language of ["typescript", "python", "java", "go", "rust", "csharp"]) assert.match(config, new RegExp(`\\b${language}:`));
});

// ---- a small suite of our own, run on the TypeScript target only (the other five have no column here)

const SDK = `import { get, model, sdk, t } from "@sdkloom/core";
const Pet = model("Pet", { id: t.string() });
export default sdk("Mini", {
  servers: { production: "https://api.example.com" },
  operations: { getPet: get("/pets/{id}", { path: { id: t.string() }, returns: Pet }) },
});
`;

const CONFIG = `import { defineConfig } from "@sdkloom/core";
export default defineConfig({ name: "mini", version: "0.1.0", source: "sdk/index.ts", scenarios: "cases", targets: { typescript: { package: "mini" } } });
`;

function caseFile(id: string, expectedId = "a"): string {
  return JSON.stringify({
    id,
    name: `getPet answers ${expectedId}`,
    level: "MUST",
    requirements: ["SDKL-HTTP-002"],
    config: {},
    call: { op: "getPet", args: { id: "a" } },
    expectRequest: { method: "GET", path: "/pets/a" },
    respond: { status: 200, json: { id: "a" } },
    expect: { equals: { id: expectedId } },
  });
}

let counter = 0;

function project(cases: Readonly<Record<string, string>>, notApplicable: unknown = {}): string {
  counter += 1;
  const root = join(scratch, `p${counter}`);
  const files: Record<string, string> = {
    "conformance/sdkloom.config.ts": CONFIG,
    "conformance/sdk/index.ts": SDK,
    "conformance/index.json": JSON.stringify({ suite: "0.1.0", cases: Object.keys(cases).sort() }),
    "conformance/not-applicable.json": JSON.stringify(notApplicable),
    ...Object.fromEntries(Object.entries(cases).map(([id, text]) => [`conformance/cases/${id}.json`, text])),
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

test("a language with no runtime column is reported as skipped, never as passed", async () => {
  const root = project({ "0001-get": caseFile("0001-get") });

  const result = await sdkloom(root, "conformance", "run");

  assert.match(result.out, /typescript: (passed|PARTIAL —)/);
  for (const language of ["python", "java", "go", "rust", "csharp"]) assert.match(result.out, new RegExp(`${language}: SKIPPED — no runtime column for this target`));
  assert.match(result.out, /(1 passed · 0 failed · 5 skipped · 0 partial|0 passed · 0 failed · 5 skipped · 1 partial) · 0 unsupported/);
  assert.equal(result.code, 0, result.out);
});

test("--strict fails when a language was skipped", async () => {
  const root = project({ "0001-get": caseFile("0001-get") });

  const result = await sdkloom(root, "conformance", "run", "--strict");

  assert.equal(result.code, 1);
  assert.match(result.out, /problem: strict: python was skipped/);
  assert.match(result.out, /conformance: FAILED/);
});

test("a failing case fails its language and the run", async () => {
  const root = project({ "0001-get": caseFile("0001-get", "wrong") });

  const result = await sdkloom(root, "conformance", "run");

  assert.equal(result.code, 1);
  assert.match(result.out, /expected result \{"id":"wrong"\}/);
  assert.match(result.out, /typescript: FAILED/);
});

test("a case declared not applicable is not run there, and shows as n/a with its reason", async () => {
  const root = project(
    { "0001-get": caseFile("0001-get"), "0002-get-wrong": caseFile("0002-get-wrong", "wrong") },
    { typescript: { "0002-get-wrong": "this case cannot hold in TypeScript" } },
  );

  const result = await sdkloom(root, "conformance", "run");

  assert.equal(result.code, 0, result.out);
  assert.match(result.out, /typescript: (passed \(1 case declared n\/a\)|PARTIAL —)/);
  assert.match(result.out, /typescript 0002-get-wrong n\/a: this case cannot hold in TypeScript/);
  assert.match(result.out, /0002-get-wrong\b.*\bn\/a/);
});

test("a language whose every case is declared not applicable is unsupported, and nothing else running fails the run", async () => {
  const root = project({ "0001-get": caseFile("0001-get") }, { typescript: { "0001-get": "no such feature" } });

  const result = await sdkloom(root, "conformance", "run");

  assert.match(result.out, /typescript: UNSUPPORTED/);
  assert.match(result.out, /problem: no target ran any case/);
  assert.equal(result.code, 1);
});

test("an empty suite fails instead of passing vacuously", async () => {
  const root = project({});

  const result = await sdkloom(root, "conformance", "run");

  assert.equal(result.code, 1);
  assert.match(result.out + result.err, /no cases|0 cases/);
});

test("conformance check rejects a language the suite does not cover in not-applicable.json", async () => {
  const root = project({ "0001-get": caseFile("0001-get") }, { pyton: { "0001-get": "typo" } });

  const result = await sdkloom(root, "conformance", "check");

  assert.equal(result.code, 1);
  assert.match(result.out, /not-applicable\.json pyton: unknown language/);
});
