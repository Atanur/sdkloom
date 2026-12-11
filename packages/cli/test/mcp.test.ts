// CLI contracts and the MCP server: argument checking, the JSON-RPC methods, a tool call that runs the real CLI, and the
// stdio loop.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { argvFor, CONTRACTS, inputSchema } from "../src/contracts.ts";
import { handleMessage, INVALID_PARAMS, INVALID_REQUEST, METHOD_NOT_FOUND, PARSE_ERROR, serveMcp, type McpContext } from "../src/mcp.ts";
import { run } from "../src/run.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const root = mkdtempSync(join(REPO, ".tmp", "mcp-"));
after(() => rmSync(root, { recursive: true, force: true }));

const context: McpContext = { root, version: "9.9.9", runCli: run };
const contract = (tool: string) => {
  const found = CONTRACTS.find((candidate) => candidate.tool === tool);
  assert.ok(found, tool);
  return found;
};

test("contracts have unique tool names and none publishes, records or calls an API", () => {
  const tools = CONTRACTS.map((item) => item.tool);
  assert.equal(new Set(tools).size, tools.length);
  assert.ok(tools.every((tool) => /^[a-z][a-z_]*$/.test(tool)));
  const words = CONTRACTS.flatMap((item) => [...item.command, ...item.fixed]);
  for (const forbidden of ["publish", "record", "contract", "--yes", "serve"]) assert.ok(!words.includes(forbidden), forbidden);
  assert.deepEqual(inputSchema(contract("docs_coverage")), {
    type: "object",
    properties: { min: { type: "integer", description: contract("docs_coverage").args[0]?.description, minimum: 0, maximum: 100 } },
    additionalProperties: false,
  });
});

test("argvFor builds the exact command and refuses anything outside the contract", () => {
  assert.deepEqual(argvFor(contract("docs_coverage"), { min: 80 }, root), { ok: true, argv: ["docs", "coverage", "--json", "--min", "80"] });
  assert.deepEqual(argvFor(contract("import_openapi_dry_run"), { file: "api.json", tags: "pets" }, root), { ok: true, argv: ["import", "openapi", "api.json", "--dry-run", "--json", "--tags", "pets"] });
  assert.deepEqual(argvFor(contract("ci_workflow_check"), { provenance: true }, root), { ok: true, argv: ["ci", "github", "--check", "--provenance"] });
  assert.deepEqual(argvFor(contract("build_check"), undefined, root), { ok: true, argv: ["build", "--check", "--json"] });
  const refused = (tool: string, input: unknown): string => {
    const result = argvFor(contract(tool), input, root);
    assert.equal(result.ok, false);
    return result.ok ? "" : result.message;
  };
  assert.match(refused("build_check", { yes: true }), /unknown argument: yes/);
  assert.match(refused("docs_coverage", { min: 101 }), /whole number from 0 to 100/);
  assert.match(refused("import_openapi_dry_run", {}), /file is required/);
  assert.match(refused("import_openapi_dry_run", { file: "--force" }), /does not start with "-"/);
  assert.match(refused("import_openapi_dry_run", { file: "../../etc/passwd" }), /escapes/);
  assert.match(refused("api_diff", { fail_on: "huge" }), /one of major, minor, patch/);
  assert.match(refused("ci_workflow_check", { provenance: "yes" }), /must be a boolean/);
  assert.match(refused("build_check", []), /must be an object/);
});

test("initialize, ping and tools/list follow the protocol", async () => {
  const init = await handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "1" } } }, context);
  assert.deepEqual((init?.["result"] as { protocolVersion: string; serverInfo: unknown }).protocolVersion, "2025-03-26");
  assert.deepEqual((init?.["result"] as { serverInfo: unknown }).serverInfo, { name: "sdkloom", version: "9.9.9" });
  const unknownVersion = await handleMessage({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } }, context);
  assert.equal((unknownVersion?.["result"] as { protocolVersion: string }).protocolVersion, "2025-06-18");
  assert.equal(await handleMessage({ jsonrpc: "2.0", method: "notifications/initialized" }, context), undefined);
  assert.deepEqual(await handleMessage({ jsonrpc: "2.0", id: "p", method: "ping" }, context), { jsonrpc: "2.0", id: "p", result: {} });
  const list = await handleMessage({ jsonrpc: "2.0", id: 3, method: "tools/list" }, context);
  const tools = (list?.["result"] as { tools: { name: string; annotations: { readOnlyHint: boolean; openWorldHint: boolean } }[] }).tools;
  assert.deepEqual(tools.map((tool) => tool.name), CONTRACTS.map((item) => item.tool));
  assert.equal(tools.find((tool) => tool.name === "build")?.annotations.readOnlyHint, false);
  assert.ok(tools.every((tool) => tool.annotations.openWorldHint === false));
});

test("errors: unknown method, unknown tool, malformed request", async () => {
  assert.equal(((await handleMessage({ jsonrpc: "2.0", id: 4, method: "resources/list" }, context))?.["error"] as { code: number }).code, METHOD_NOT_FOUND);
  assert.equal(((await handleMessage({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "publish" } }, context))?.["error"] as { code: number }).code, INVALID_PARAMS);
  assert.equal(((await handleMessage({ id: 6, method: "ping" }, context))?.["error"] as { code: number }).code, INVALID_REQUEST);
  assert.equal(((await handleMessage({ jsonrpc: "2.0", id: 7, method: "ping", params: [] }, context))?.["error"] as { code: number }).code, INVALID_REQUEST);
});

test("tools/call runs the CLI in the project and returns its JSON as structured content", async () => {
  assert.equal(await run(["init"], { cwd: root, out: () => undefined, err: () => undefined }), 0);
  const answer = await handleMessage({ jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "docs_coverage", arguments: {} } }, context);
  const result = answer?.["result"] as { isError: boolean; structuredContent: { command: string; kind: string }; content: { text: string }[] };
  assert.equal(result.isError, false);
  assert.equal(result.structuredContent.command, "docs coverage");
  assert.equal(result.structuredContent.kind, "api");
  assert.match(result.content[0]?.text ?? "", /exit 0: passed$/);

  const refused = await handleMessage({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "docs_coverage", arguments: { min: "all" } } }, context);
  assert.equal((refused?.["result"] as { isError: boolean }).isError, true);

  const failing = await handleMessage({ jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "build_check" } }, context);
  const failed = failing?.["result"] as { isError: boolean; content: { text: string }[] };
  assert.equal(failed.isError, true, "nothing is built yet");
  assert.match(failed.content[0]?.text ?? "", /exit 1: the check found problems/);
});

test("the stdio loop answers each line in order, reports bad JSON and skips notifications", async () => {
  async function* input(): AsyncGenerator<string> {
    yield '{"jsonrpc":"2.0","id":1,"method":"pi';
    yield 'ng"}\nnot json\n{"jsonrpc":"2.0","method":"notifications/initialized"}\n\n';
    yield '{"jsonrpc":"2.0","id":2,"method":"ping"}';
  }
  const written: string[] = [];
  await serveMcp(input(), (line) => written.push(line), context);
  assert.deepEqual(written.map((line) => JSON.parse(line) as Record<string, unknown>), [
    { jsonrpc: "2.0", id: 1, result: {} },
    { jsonrpc: "2.0", id: null, error: { code: PARSE_ERROR, message: "invalid JSON" } },
    { jsonrpc: "2.0", id: 2, result: {} },
  ]);
});

test("sdkloom contracts prints the list for people and as JSON", async () => {
  const out: string[] = [];
  assert.equal(await run(["contracts"], { cwd: root, out: (line) => out.push(line), err: () => undefined }), 0);
  assert.ok(out.includes("docs_coverage: sdkloom docs coverage --json (read-only, JSON)"));
  const json: string[] = [];
  assert.equal(await run(["contracts", "--json"], { cwd: root, out: (line) => json.push(line), err: () => undefined }), 0);
  const document = JSON.parse(json.join("\n")) as { schemaVersion: number; contracts: { tool: string; inputSchema: unknown }[] };
  assert.equal(document.schemaVersion, 1);
  assert.equal(document.contracts.length, CONTRACTS.length);
});

test("sdkloom mcp speaks JSON-RPC on stdio and prints nothing else", () => {
  const input = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "docs_coverage", arguments: {} } },
  ].map((message) => JSON.stringify(message)).join("\n");
  const result = spawnSync(process.execPath, [join(REPO, "packages", "cli", "src", "main.ts"), "mcp"], { encoding: "utf8", cwd: root, input: `${input}\n`, timeout: 60_000 });
  assert.equal(result.status, 0, result.stderr);
  const answers = result.stdout.trim().split("\n").map((line) => JSON.parse(line) as { id: number; result: { isError?: boolean; structuredContent?: { kind: string } } });
  assert.deepEqual(answers.map((answer) => answer.id), [1, 2]);
  assert.equal(answers[1]?.result.structuredContent?.kind, "api");
});
