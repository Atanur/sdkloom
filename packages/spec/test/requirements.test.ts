import { test } from "node:test";
import assert from "node:assert/strict";
import { checkRequirementLinks, extractRequirementTags, parseRequirements } from "../src/index.ts";

const DOC = [
  "# HTTP",
  "",
  "### SDKL-HTTP-001 (MUST) — status: stable",
  "Query parameters keep the order of the definition.",
  "",
  "### SDKL-HTTP-002 (SHOULD) — status: draft",
  "Header names are sent in lower case.",
  "They are compared case-insensitively.",
].join("\n");

test("parses requirements with level, status, text and line", () => {
  const result = parseRequirements(DOC, "http.md");

  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.requirements, [
    {
      id: "SDKL-HTTP-001",
      level: "MUST",
      status: "stable",
      text: "Query parameters keep the order of the definition.",
      file: "http.md",
      line: 3,
    },
    {
      id: "SDKL-HTTP-002",
      level: "SHOULD",
      status: "draft",
      text: "Header names are sent in lower case.\nThey are compared case-insensitively.",
      file: "http.md",
      line: 6,
    },
  ]);
});

test("accepts a plain hyphen instead of an em dash", () => {
  const result = parseRequirements("### SDKL-A-1 (MAY) - status: draft\nText.", "a.md");

  assert.deepEqual(result.errors, []);
  assert.equal(result.requirements[0]?.id, "SDKL-A-1");
});

test("ignores headings of other levels", () => {
  const result = parseRequirements("## Section\n#### Detail\ntext", "a.md");

  assert.deepEqual(result, { requirements: [], errors: [] });
});

test("reports a malformed requirement heading", () => {
  const result = parseRequirements("### SDKL-HTTP-003 MUST", "http.md");

  assert.deepEqual(result.errors, [
    { file: "http.md", line: 1, message: "invalid requirement heading; expected: ### ID (MUST|SHOULD|MAY) — status: draft|stable" },
  ]);
});

test("reports a duplicate requirement id", () => {
  const result = parseRequirements(`${DOC}\n### SDKL-HTTP-001 (MUST) — status: draft\nAgain.`, "http.md");

  assert.deepEqual(result.errors, [{ file: "http.md", line: 9, message: "duplicate requirement SDKL-HTTP-001" }]);
});

test("reports a requirement without text", () => {
  const result = parseRequirements("### SDKL-A-1 (MUST) — status: draft\n\n", "a.md");

  assert.deepEqual(result.errors, [{ file: "a.md", line: 1, message: "requirement SDKL-A-1 has no text" }]);
});

test("extractRequirementTags finds tags and their lines", () => {
  const text = "x = 1\n# @requirement SDKL-HTTP-001\n// @requirement SDKL-HTTP-002 trailing words";

  assert.deepEqual(extractRequirementTags(text, "a.py"), [
    { id: "SDKL-HTTP-001", file: "a.py", line: 2 },
    { id: "SDKL-HTTP-002", file: "a.py", line: 3 },
  ]);
});

test("checkRequirementLinks reports unknown references and untested requirements", () => {
  const { requirements } = parseRequirements(DOC, "http.md");
  const issues = checkRequirementLinks(requirements, [
    { id: "SDKL-HTTP-001", file: "test_http.py", line: 1, kind: "test", kit: "python" },
    { id: "SDKL-HTTP-001", file: "HttpTest.java", line: 1, kind: "test", kit: "java" },
    { id: "SDKL-NOPE-9", file: "http.py", line: 4, kind: "implementation" },
    { id: "SDKL-HTTP-002", file: "http.py", line: 8, kind: "implementation" },
  ]);

  assert.deepEqual(
    issues.map((issue) => `${issue.file}:${issue.line} ${issue.code} ${issue.message}`),
    ["http.md:6 REQ002 SDKL-HTTP-002 has no test", "http.py:4 REQ001 unknown requirement SDKL-NOPE-9"],
  );
});

test("checkRequirementLinks accepts requirements that all have tests", () => {
  const { requirements } = parseRequirements(DOC, "http.md");
  const issues = checkRequirementLinks(requirements, [
    { id: "SDKL-HTTP-001", file: "a", line: 1, kind: "test", kit: "python" },
    { id: "SDKL-HTTP-001", file: "c", line: 1, kind: "test", kit: "java" },
    { id: "SDKL-HTTP-002", file: "b", line: 1, kind: "test" },
  ]);

  assert.deepEqual(issues, []);
});

test("a stable requirement must be tested by at least two kits", () => {
  const { requirements } = parseRequirements(DOC, "http.md");
  const issues = checkRequirementLinks(requirements, [
    { id: "SDKL-HTTP-001", file: "kits/python/tests/a.py", line: 1, kind: "test", kit: "python" },
    { id: "SDKL-HTTP-001", file: "kits/python/tests/b.py", line: 1, kind: "test", kit: "python" },
    { id: "SDKL-HTTP-001", file: "conformance/cases/x.json", line: 1, kind: "test" },
    { id: "SDKL-HTTP-002", file: "kits/python/tests/a.py", line: 2, kind: "test", kit: "python" },
  ]);

  assert.deepEqual(
    issues.map((issue) => `${issue.file}:${issue.line} ${issue.code} ${issue.message}`),
    ["http.md:3 REQ003 SDKL-HTTP-001 is stable but only tested by 1 kit (python); stable needs tests in at least 2 kits"],
  );
});
