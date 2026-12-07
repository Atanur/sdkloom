import { test } from "node:test";
import assert from "node:assert/strict";
import { markdownCell, markdownTable, readmeExamples } from "../src/readme.ts";

test("a table cell is one line with its pipes escaped", () => {
  assert.equal(markdownCell("First\nSecond Third | Fourth "), "First Second Third \\| Fourth");
});

test("a table has a header, a separator and one row per entry", () => {
  assert.deepEqual(markdownTable(["Name", "Type"], [["id", "`string | null`"], ["note", "a\nb"]]), ["| Name | Type |", "|---|---|", "| id | `string \\| null` |", "| note | a b |"]);
});

const README = ["# Title", "", "```sh", "npm install x", "```", "", "```ts", "const a = 1;", "```", "", "text", "", "```python", "a = 1", "```", "", "```ts", "const b = 2;", "```", "", "```ts", "unfinished"].join("\n");

test("examples are the closed fenced blocks of the wanted languages, numbered per language", () => {
  assert.deepEqual(readmeExamples(README, ["ts"]), [
    { language: "ts", code: "const a = 1;\n", index: 0 },
    { language: "ts", code: "const b = 2;\n", index: 1 },
  ]);
  assert.deepEqual(readmeExamples(README, ["python", "sh"]).map((example) => [example.language, example.index]), [["sh", 0], ["python", 0]]);
  assert.deepEqual(readmeExamples(README, ["go"]), []);
});

test("a fence with extra text is not an opening fence, and CRLF files work", () => {
  assert.deepEqual(readmeExamples("```ts title\ncode\n```\n", ["ts"]), []);
  assert.deepEqual(readmeExamples("```ts\r\nlet a;\r\n```\r\n", ["ts"]), [{ language: "ts", code: "let a;\n", index: 0 }]);
});
