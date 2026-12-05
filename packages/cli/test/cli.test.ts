import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { run } from "../src/run.ts";

// Every test builds a throw-away workspace so no fixture files live in the repository.
// Sources use example.org on purpose: they are synthetic, not real citations.

const SEND_BLOCK = [
  "# @block http.send",
  "# @summary Sends a request.",
  "# @versions >=3.8",
  "# @source [1] https://docs.example.org/http",
  '# @quote [1] "Open the URL."',
  "# @retrieved 2026-12-05",
  "# @tests tests/test_http.py",
  "# @requirement SDKL-SAMPLE-001",
  "def send(): pass",
  "# @end",
];

const CASE = {
  id: "0001-sample",
  name: "sample",
  level: "MUST",
  requirements: ["SDKL-SAMPLE-001"],
  call: { op: "getOrder", args: {} },
  respond: { status: 200, json: {} },
  expect: { equals: {} },
};

function baseFiles(): Record<string, string> {
  return {
    "kits/allowed-sources.json": JSON.stringify({ sources: ["docs.example.org"] }),
    "kits/sample/kit.json": JSON.stringify({ name: "sample", language: "python", version: "0.1.0", supports: ">=3.8" }),
    "kits/sample/versions.json": JSON.stringify({ default: { range: ">=3.8", test: ["3.8"] } }),
    "kits/sample/src/http.py": SEND_BLOCK.join("\n"),
    "kits/sample/tests/test_http.py": "# @requirement SDKL-SAMPLE-001\n",
    "spec/requirements/sample.md": "### SDKL-SAMPLE-001 (MUST) — status: draft\nSends requests.\n",
    "conformance/index.json": JSON.stringify({ suite: "0.1.0", cases: ["0001-sample"] }),
    "conformance/not-applicable.json": "{}",
    "conformance/cases/0001-sample.json": JSON.stringify(CASE),
  };
}

interface Outcome {
  readonly code: number;
  readonly out: string[];
  readonly err: string[];
}

function runIn(files: Record<string, string>, argv: readonly string[]): Outcome {
  const root = mkdtempSync(join(tmpdir(), "sdkloom-cli-"));
  try {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    }
    const out: string[] = [];
    const err: string[] = [];
    const code = run(argv, { cwd: root, out: (line) => out.push(line), err: (line) => err.push(line) });
    return { code, out, err };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("kit check passes a complete kit", () => {
  const result = runIn(baseFiles(), ["kit", "check", "kits/sample"]);

  assert.equal(result.code, 0);
  assert.deepEqual(result.out, ["kit sample: 1 block, no issues"]);
});

test("kit check lists issues and fails", () => {
  const files = { ...baseFiles(), "kits/sample/src/http.py": SEND_BLOCK.filter((line) => !line.includes("@summary")).join("\n") };
  const result = runIn(files, ["kit", "check", "kits/sample"]);

  assert.equal(result.code, 1);
  assert.deepEqual(result.out, ["src/http.py:1 KIT001 http.send: missing @summary", "kit sample: 1 block, 1 issue"]);
});

test("kit check only reads source files of the kit's language", () => {
  const files = {
    ...baseFiles(),
    "kits/sample/src/notes.txt": "# @block never.closed\n",
    "kits/sample/src/__pycache__/http.cpython-315.pyc": "# @block also.never.closed\n",
  };
  const result = runIn(files, ["kit", "check", "kits/sample"]);

  assert.equal(result.code, 0);
  assert.deepEqual(result.out, ["kit sample: 1 block, no issues"]);
});

test("kit check reports parse errors", () => {
  const files = { ...baseFiles(), "kits/sample/src/http.py": SEND_BLOCK.slice(0, -1).join("\n") };
  const result = runIn(files, ["kit", "check", "kits/sample"]);

  assert.equal(result.code, 1);
  assert.ok(result.out.includes("src/http.py:1 PARSE block http.send is not closed with @end"));
});

test("kit check validates versions.json", () => {
  const files = { ...baseFiles(), "kits/sample/versions.json": JSON.stringify({ default: { range: ">=3.8", test: ["2.7"] } }) };
  const result = runIn(files, ["kit", "check", "kits/sample"]);

  assert.equal(result.code, 1);
  assert.ok(result.out.includes("versions.json VERSIONS default.test: 2.7 is outside >=3.8"));
});

test("kit check accepts an explicit allowed-sources file", () => {
  const files = { ...baseFiles(), "kits/allowed-sources.json": JSON.stringify({ sources: [] }), "other.json": JSON.stringify({ sources: ["docs.example.org"] }) };

  assert.equal(runIn(files, ["kit", "check", "kits/sample"]).code, 1);
  assert.equal(runIn(files, ["kit", "check", "kits/sample", "--allowed-sources", "other.json"]).code, 0);
});

test("kit check fails clearly when the kit or its files are missing or invalid", () => {
  const missing = runIn(baseFiles(), ["kit", "check", "kits/nope"]);
  assert.equal(missing.code, 1);
  assert.deepEqual(missing.err, ["kits/nope/kit.json: file not found"]);

  const broken = runIn({ ...baseFiles(), "kits/sample/kit.json": "{" }, ["kit", "check", "kits/sample"]);
  assert.equal(broken.code, 1);
  assert.match(broken.err[0] ?? "", /^kits\/sample\/kit\.json: invalid JSON/);

  const unknownLanguage = runIn({ ...baseFiles(), "kits/sample/kit.json": JSON.stringify({ name: "x", language: "cobol", version: "0.1.0", supports: "*" }) }, [
    "kit",
    "check",
    "kits/sample",
  ]);
  assert.equal(unknownLanguage.code, 1);
  assert.deepEqual(unknownLanguage.err, ["kits/sample/kit.json: unsupported language cobol"]);
});

test("spec check passes when every requirement is tested", () => {
  const result = runIn(baseFiles(), ["spec", "check"]);

  assert.equal(result.code, 0);
  assert.deepEqual(result.out, ["1 requirement, no issues"]);
});

test("spec check reports untested requirements and unknown references", () => {
  const files = {
    ...baseFiles(),
    "kits/sample/tests/test_http.py": "# @requirement SDKL-OTHER-001\n",
    "conformance/cases/0001-sample.json": JSON.stringify({ ...CASE, requirements: ["SDKL-OTHER-001"] }),
  };
  const result = runIn(files, ["spec", "check"]);

  assert.equal(result.code, 1);
  assert.deepEqual(result.out, [
    "conformance/cases/0001-sample.json:1 REQ001 unknown requirement SDKL-OTHER-001",
    "kits/sample/tests/test_http.py:1 REQ001 unknown requirement SDKL-OTHER-001",
    "spec/requirements/sample.md:1 REQ002 SDKL-SAMPLE-001 has no test",
    "1 requirement, 3 issues",
  ]);
});

test("conformance check passes a valid suite", () => {
  const result = runIn(baseFiles(), ["conformance", "check"]);

  assert.equal(result.code, 0);
  assert.deepEqual(result.out, ["1 case, no issues"]);
});

test("conformance check reports invalid cases and mismatched ids", () => {
  const files = {
    ...baseFiles(),
    "conformance/cases/0001-sample.json": JSON.stringify({ ...CASE, id: "0002-other", level: "NEVER" }),
  };
  const result = runIn(files, ["conformance", "check"]);

  assert.equal(result.code, 1);
  assert.deepEqual(result.out, [
    "conformance/cases/0001-sample.json id: must match the file name 0001-sample",
    "conformance/cases/0001-sample.json level: must be one of MUST, SHOULD, MAY",
    "1 case, 2 issues",
  ]);
});

test("help prints usage and unknown commands fail", () => {
  const help = runIn({}, ["help"]);
  assert.equal(help.code, 0);
  assert.match(help.out.join("\n"), /Usage: sdkloom/);

  const unknown = runIn({}, ["frobnicate"]);
  assert.equal(unknown.code, 2);
  assert.match(unknown.err.join("\n"), /unknown command: frobnicate/);
});
