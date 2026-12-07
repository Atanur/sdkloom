// A parameter has a name in code and another on the wire (payments' listStatements: accountId is account_id, perPage is
// per_page, sortOrder is sort_order, requestId is the x-request-id header). Every language's generated client calls the
// operation with the names in code and sends the wire names. Nothing here runs another language's tools: the generated
// source is read as text; the scenarios in examples/payments and conformance/ run it for real.

import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { buildInMemory, type BuildResult } from "../src/build.ts";
import { loadProject } from "../src/project.ts";

const EXAMPLE = join(import.meta.dirname, "..", "..", "..", "examples", "payments");

let cached: Promise<BuildResult> | undefined;
const built = (): Promise<BuildResult> => (cached ??= loadProject(EXAMPLE).then(buildInMemory));

/** All generated source of one target, as one text. */
async function source(name: string): Promise<string> {
  const target = (await built()).targets.find((candidate) => candidate.name === name);
  assert.ok(target !== undefined, `no target ${name}`);
  return [...target.files.values()].join("\n");
}

test("the IR keeps the name in code and the wire name of every parameter, and api.json carries both", async () => {
  const { ir, api } = await built();
  const operation = ir.operations.find((candidate) => candidate.name === "listStatements");

  assert.deepEqual(
    operation?.params.map((param) => [param.in, param.name, param.wire]),
    [["path", "accountId", "account_id"], ["query", "perPage", "per_page"], ["query", "sortOrder", "sort_order"], ["header", "requestId", "x-request-id"]],
  );
  assert.equal(operation?.path, "/accounts/{account_id}/statements");
  assert.match(api, /"wire": "per_page"/);
  assert.match(api, /"wire": "x-request-id"/);
});

test("TypeScript: the arguments use the names in code, the operation spec the wire names", async () => {
  const text = await source("typescript");

  assert.match(text, /readonly accountId: string;[\s\S]*?readonly perPage\?: number;[\s\S]*?readonly sortOrder\?: [\s\S]*?readonly requestId\?: string;/);
  assert.match(text, /params: \[\{ name: "accountId", wire: "account_id", in: "path" \}, \{ name: "perPage", wire: "per_page", in: "query" \}, \{ name: "sortOrder", wire: "sort_order", in: "query" \}, \{ name: "requestId", wire: "x-request-id", in: "header" \}\]/);
  assert.match(text, /path: "\/accounts\/\{account_id\}\/statements"/);
  assert.doesNotMatch(text, /readonly per_page|readonly account_id|readonly "x-request-id"/);
});

test("Python: the keyword arguments are snake_case names in code, the spec and the arguments sent use the wire names", async () => {
  const text = await source("python");

  assert.match(text, /ParamSpec\("account_id", "path"\), ParamSpec\("per_page", "query"\), ParamSpec\("sort_order", "query"\), ParamSpec\("x-request-id", "header"\)/);
  assert.match(text, /\{"account_id": account_id, "per_page": per_page, "sort_order": sort_order, "x-request-id": request_id\}/);
  assert.match(text, /def list_statements\(self, account_id: str, \*, per_page: [^,]+, sort_order: [^,]+, request_id: /);
});

test("Java: the params builder uses names in code, the spec and the arguments sent use the wire names", async () => {
  const text = await source("java");

  assert.match(text, /\.param\("account_id", "path"\)\s*\.param\("per_page", "query"\)\s*\.param\("sort_order", "query"\)\s*\.param\("x-request-id", "header"\)/);
  assert.match(text, /args\$\.put\("account_id", accountId\);/);
  assert.match(text, /args\$\.put\("per_page", params\.perPage\(\)\);/);
  assert.match(text, /args\$\.put\("x-request-id", params\.requestId\(\)\);/);
  assert.match(text, /public Builder perPage\(/);
});

test("Go: the params struct uses names in code, the request names the wire names", async () => {
  const text = await source("go");

  assert.match(text, /Path: map\[string\]any\{"account_id": accountID\}/);
  assert.match(text, /\{Name: "per_page", Value: [^\n]*params\.PerPage[^\n]*\{Name: "sort_order", Value: [^\n]*params\.SortOrder/);
  assert.match(text, /Headers: \[\]sdkruntime\.QueryParam\{\{Name: "x-request-id", Value: [^\n]*params\.RequestID/);
  assert.match(text, /\tPerPage /);
});

test("Rust: the params struct uses snake_case names in code, the request names the wire names", async () => {
  const text = await source("rust");

  assert.match(text, /path: vec!\[\("account_id", account_id\.to_json\(\)\)\]/);
  assert.match(text, /query: vec!\[\("per_page", params\.per_page\.to_json\(\)\), \("sort_order", params\.sort_order\.to_json\(\)\)\]/);
  assert.match(text, /headers: vec!\[\("x-request-id", params\.request_id\.to_json\(\)\)\]/);
});

test("C#: the parameters class uses names in code, the request names the wire names", async () => {
  const text = await source("csharp");

  assert.match(text, /P\("account_id", /);
  assert.match(text, /P\("per_page", [^\n]*named\.PerPage/);
  assert.match(text, /P\("sort_order", [^\n]*named\.SortOrder/);
  assert.match(text, /P\("x-request-id", [^\n]*named\.RequestId/);
  assert.match(text, /public [^\n]* PerPage \{ get; set; \}/);
});
