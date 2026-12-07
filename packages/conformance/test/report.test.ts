import { test } from "node:test";
import assert from "node:assert/strict";
import { buildReport, renderReport, type ColumnInput, type ReportInput } from "../src/index.ts";

const CASES = [
  { id: "0001-a", name: "a" },
  { id: "0002-b", name: "b" },
];

function column(label: string, language: string, skipped?: string): ColumnInput {
  return skipped === undefined ? { label, language } : { label, language, skipped };
}

function input(change: Partial<ReportInput> = {}): ReportInput {
  return {
    cases: CASES,
    languages: ["ts", "python"],
    columns: [column("ts@24", "ts"), column("python@3.8", "python")],
    results: new Map([
      ["ts@24:0001-a", "pass"],
      ["ts@24:0002-b", "pass"],
      ["python@3.8:0001-a", "pass"],
      ["python@3.8:0002-b", "pass"],
    ]),
    notApplicable: {},
    strict: false,
    ...change,
  };
}

test("a suite that ran everywhere and passed is ok", () => {
  const report = buildReport(input());

  assert.equal(report.ok, true);
  assert.deepEqual(
    report.languages.map((entry) => [entry.language, entry.status]),
    [
      ["ts", "passed"],
      ["python", "passed"],
    ],
  );
});

test("a failing case fails its language and the report", () => {
  const report = buildReport(input({ results: new Map([["ts@24:0001-a", "pass"], ["ts@24:0002-b", "fail"], ["python@3.8:0001-a", "pass"], ["python@3.8:0002-b", "pass"]]) }));

  assert.equal(report.ok, false);
  assert.equal(report.languages[0]?.status, "failed");
});

test("a case with no result on a column that should have run is a failure, not a pass", () => {
  const report = buildReport(input({ results: new Map([["ts@24:0001-a", "pass"], ["python@3.8:0001-a", "pass"], ["python@3.8:0002-b", "pass"]]) }));

  assert.equal(report.ok, false);
  assert.equal(report.languages[0]?.status, "failed");
  assert.match(report.problems.join("\n"), /ts@24 0002-b: no result/);
});

test("a language whose every column was skipped is reported as skipped with the reason, never as passed", () => {
  const report = buildReport(input({ columns: [column("ts@24", "ts"), column("python@3.8", "python", "not installed")], results: new Map([["ts@24:0001-a", "pass"], ["ts@24:0002-b", "pass"]]) }));

  const python = report.languages[1];
  assert.equal(python?.status, "skipped");
  assert.deepEqual(python?.skipped, [{ label: "python@3.8", reason: "not installed" }]);
  assert.equal(report.ok, true);
});

test("a language with some columns skipped is partial", () => {
  const report = buildReport(
    input({
      columns: [column("ts@18", "ts", "not installed"), column("ts@24", "ts"), column("python@3.8", "python")],
      results: new Map([["ts@24:0001-a", "pass"], ["ts@24:0002-b", "pass"], ["python@3.8:0001-a", "pass"], ["python@3.8:0002-b", "pass"]]),
    }),
  );

  assert.equal(report.languages[0]?.status, "partial");
  assert.equal(report.ok, true);
});

test("strict mode fails when a language is skipped or partial", () => {
  const skipped = buildReport(input({ strict: true, columns: [column("ts@24", "ts"), column("python@3.8", "python", "not installed")], results: new Map([["ts@24:0001-a", "pass"], ["ts@24:0002-b", "pass"]]) }));
  const partial = buildReport(input({ strict: true, columns: [column("ts@18", "ts", "not installed"), column("ts@24", "ts"), column("python@3.8", "python")], results: new Map([["ts@24:0001-a", "pass"], ["ts@24:0002-b", "pass"], ["python@3.8:0001-a", "pass"], ["python@3.8:0002-b", "pass"]]) }));

  assert.equal(skipped.ok, false);
  assert.equal(partial.ok, false);
});

test("nothing ran at all is never ok, strict or not", () => {
  const report = buildReport(input({ columns: [column("ts@24", "ts", "not installed"), column("python@3.8", "python", "not installed")], results: new Map() }));

  assert.equal(report.ok, false);
  assert.match(report.problems.join("\n"), /no target ran any case/);
});

test("an empty suite is not ok", () => {
  const report = buildReport(input({ cases: [], results: new Map() }));

  assert.equal(report.ok, false);
  assert.match(report.problems.join("\n"), /the suite has no cases/);
});

test("a language with no column at all is skipped, not silently absent", () => {
  const report = buildReport(input({ languages: ["ts", "python", "go"] }));

  assert.equal(report.languages[2]?.status, "skipped");
  assert.equal(report.ok, true);
  assert.equal(buildReport(input({ languages: ["ts", "python", "go"], strict: true })).ok, false);
});

test("cases declared not applicable show as n/a with their reason and the language is unsupported when nothing else applies", () => {
  const report = buildReport(
    input({
      notApplicable: { python: { "0001-a": "no such feature", "0002-b": "no such feature" } },
      results: new Map([["ts@24:0001-a", "pass"], ["ts@24:0002-b", "pass"], ["python@3.8:0001-a", "n/a"], ["python@3.8:0002-b", "n/a"]]),
      strict: true,
    }),
  );

  const python = report.languages[1];
  assert.equal(python?.status, "unsupported");
  assert.deepEqual(python?.notApplicable, [
    { id: "0001-a", reason: "no such feature" },
    { id: "0002-b", reason: "no such feature" },
  ]);
  assert.equal(report.ok, true);
});

test("a language that passes the cases it supports lists the ones it declared n/a", () => {
  const report = buildReport(
    input({
      notApplicable: { python: { "0002-b": "no such feature" } },
      results: new Map([["ts@24:0001-a", "pass"], ["ts@24:0002-b", "pass"], ["python@3.8:0001-a", "pass"], ["python@3.8:0002-b", "n/a"]]),
    }),
  );

  assert.equal(report.languages[1]?.status, "passed");
  assert.deepEqual(report.languages[1]?.notApplicable, [{ id: "0002-b", reason: "no such feature" }]);
});

test("renderReport shows the matrix, every language's status and the reasons", () => {
  const report = buildReport(
    input({
      languages: ["ts", "python", "go"],
      columns: [column("ts@24", "ts"), column("python@3.8", "python", "not installed; set SDKLOOM_PYTHON_3_8"), column("go@1.26", "go")],
      notApplicable: { go: { "0002-b": "no such feature" } },
      results: new Map([["ts@24:0001-a", "pass"], ["ts@24:0002-b", "pass"], ["go@1.26:0001-a", "pass"], ["go@1.26:0002-b", "n/a"]]),
    }),
  );

  const text = renderReport(report);

  assert.match(text, /0001-a +✓ +– +✓/);
  assert.match(text, /0002-b +✓ +– +n\/a/);
  assert.match(text, /ts: passed/);
  assert.match(text, /python: SKIPPED — python@3\.8 not run: not installed; set SDKLOOM_PYTHON_3_8/);
  assert.match(text, /go: passed \(1 case declared n\/a\)/);
  assert.match(text, /go 0002-b n\/a: no such feature/);
  assert.match(text, /3 languages · 2 passed · 0 failed · 1 skipped · 0 partial · 0 unsupported/);
});

test("renderReport names a failed language and an unsupported one", () => {
  const failed = renderReport(buildReport(input({ results: new Map([["ts@24:0001-a", "fail"], ["ts@24:0002-b", "pass"], ["python@3.8:0001-a", "pass"], ["python@3.8:0002-b", "pass"]]) })));
  const unsupported = renderReport(
    buildReport(input({ notApplicable: { python: { "0001-a": "r", "0002-b": "r" } }, results: new Map([["ts@24:0001-a", "pass"], ["ts@24:0002-b", "pass"], ["python@3.8:0001-a", "n/a"], ["python@3.8:0002-b", "n/a"]]) })),
  );

  assert.match(failed, /ts: FAILED/);
  assert.match(unsupported, /python: UNSUPPORTED/);
});
