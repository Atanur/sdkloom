// sdkloom serve: a local fake API from the definition that the TypeScript, Python and Java SDKs can all talk to.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { run } from "../src/run.ts";
import { startServer } from "../src/commands/serve.ts";
import { loadProject } from "../src/project.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const root = mkdtempSync(join(REPO, ".tmp", "serve-"));
after(() => rmSync(root, { recursive: true, force: true }));

const quiet = { cwd: root, out: (): void => undefined, err: (): void => undefined };

function exec(command: string, args: readonly string[], input = ""): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "NODE_TEST_CONTEXT")), PYTHONDONTWRITEBYTECODE: "1" } });
    let output = "";
    child.stdout.on("data", (chunk) => (output += new TextDecoder().decode(chunk)));
    child.stderr.on("data", (chunk) => (output += new TextDecoder().decode(chunk)));
    child.on("close", (code) => resolve({ code, output }));
    child.stdin.end(input);
  });
}

test("the fake server answers every operation with example data, declared errors on request, and 404 otherwise", async () => {
  assert.equal(await run(["init"], quiet), 0);
  const server = await startServer(await loadProject(root), 0);
  try {
    const pet = await fetch(`${server.url}/pets/p1`);
    assert.equal(pet.status, 200);
    assert.deepEqual(JSON.parse(new TextDecoder().decode(new Uint8Array(await pet.arrayBuffer()))), { id: "string", name: "string", tag: "string" });
    const list = await fetch(`${server.url}/pets?limit=2`);
    assert.deepEqual(JSON.parse(new TextDecoder().decode(new Uint8Array(await list.arrayBuffer()))), [{ id: "string", name: "string", tag: "string" }]);
    const missing = await fetch(`${server.url}/pets/p1`, { headers: [["x-sdkloom-status", "404"]] });
    assert.equal(missing.status, 404);
    const unknown = await fetch(`${server.url}/nothing`);
    assert.equal(unknown.status, 404);
    assert.match(new TextDecoder().decode(new Uint8Array(await unknown.arrayBuffer())), /no operation for GET \/nothing/);
  } finally {
    await server.close();
  }
});

test("the TypeScript, Python and Java SDKs all connect to it", async () => {
  const restore = (await import("node:fs")).readFileSync(join(root, "sdkloom.config.ts"), "utf8");
  writeFileSync(join(root, "sdkloom.config.ts"), restore.replace('typescript: { package: "petstore-sdk" } }', 'typescript: { package: "petstore-sdk" }, python: { package: "petstore-sdk" }, java: { package: "com.example.petstore" } }'));
  assert.equal(await run(["build"], quiet), 0);
  const server = await startServer(await loadProject(root), 0);
  try {
    const sdk = (await import(pathToFileURL(join(root, "generated", "typescript", "src", "index.ts")).href)) as Record<string, new (options: object) => { getPet(args: object): Promise<{ name: string }> }>;
    const Client = sdk["PetstoreClient"];
    assert.ok(Client !== undefined);
    assert.equal((await new Client({ apiKey: "k", baseUrl: server.url }).getPet({ id: "p1" })).name, "string");

    const python = await exec("python3", [
      "-c",
      `import sys; sys.path.insert(0, ${JSON.stringify(join(root, "generated", "python"))}); from petstore_sdk import PetstoreClient; print(PetstoreClient(api_key="k", base_url=${JSON.stringify(server.url)}).get_pet("p1").name)`,
    ]);
    assert.equal(python.output.trim(), "string", python.output);

    const classes = join(root, "classes");
    const main = join(root, "Main.java");
    writeFileSync(main, `public class Main { public static void main(String[] a) { System.out.println(com.example.petstore.PetstoreClient.builder().apiKey("k").baseUrl("${server.url}").build().getPet("p1").name()); } }`);
    const sources = readdirSync(join(root, "generated", "java", "src", "main", "java"), { recursive: true }).filter((path) => path.endsWith(".java")).map((path) => join(root, "generated", "java", "src", "main", "java", path));
    const compiled = await exec("javac", ["--release", "11", "-d", classes, ...sources, main]);
    assert.equal(compiled.code, 0, compiled.output);
    const java = await exec("java", ["-cp", classes, "Main"]);
    assert.equal(java.output.trim(), "string", java.output);
  } finally {
    await server.close();
  }
});

test("recursive models get finite examples and the most specific path wins", async () => {
  const { exampleValue } = await import("../src/commands/serve.ts");
  const ir = {
    irVersion: 0 as const, name: "T", servers: [], defaultServer: "", use: [], middlewares: [], operations: [],
    types: [{ name: "Node", type: { kind: "object" as const, fields: [
      { name: "id", type: { kind: "primitive" as const, name: "string" as const }, optional: false, nullable: false },
      { name: "children", type: { kind: "list" as const, item: { kind: "ref" as const, name: "Node" } }, optional: false, nullable: false },
      { name: "parent", type: { kind: "ref" as const, name: "Node" }, optional: false, nullable: true },
    ] } }],
  };
  assert.deepEqual(exampleValue(ir, { kind: "ref", name: "Node" }), { id: "string", children: [], parent: null });
});

test("fake server examples cover the type system fixture: base64 bytes, dates, uuids, unknown values and finite recursion", async () => {
  const { exampleValue } = await import("../src/commands/serve.ts");
  const { typesIr } = await import("../../gen-typescript/test/types-fixture.ts");
  const ir = typesIr();
  const sample = exampleValue(ir, { kind: "ref", name: "Sample" }) as Record<string, unknown>;
  assert.equal(sample["on"], "2026-01-01");
  assert.equal(sample["id"], "00000000-0000-4000-8000-000000000000");
  assert.equal(sample["blob"], "AAEC");
  assert.deepEqual(sample["data"], { any: ["json"] });
  assert.deepEqual(sample["extra"], { key: { any: ["json"] } });
  assert.deepEqual(exampleValue(ir, { kind: "ref", name: "Tree" }), { label: "string", children: [] });
  assert.deepEqual(exampleValue(ir, { kind: "ref", name: "Folder" }), { name: "string", files: [{ name: "string", folder: null }] });
});

test("the fake server answers a text result in its media type and a HEAD request without a body", async () => {
  const dir = mkdtempSync(join(root, "text-"));
  writeFileSync(
    join(dir, "sdkloom.config.ts"),
    'import { defineConfig } from "@sdkloom/core";\nexport default defineConfig({ name: "report", version: "0.1.0", source: "sdk/index.ts", targets: { typescript: { package: "report-sdk" } } });\n',
  );
  mkdirSync(join(dir, "sdk"), { recursive: true });
  writeFileSync(
    join(dir, "sdk", "index.ts"),
    'import { get, head, sdk, t } from "@sdkloom/core";\nexport default sdk("Report", { servers: { production: "https://api.example.com" }, operations: { report: get("/report", { accept: "text/csv", returns: t.string() }), exists: head("/report") } });\n',
  );
  const server = await startServer(await loadProject(dir), 0);
  try {
    const csv = await fetch(`${server.url}/report`);
    const exists = await fetch(`${server.url}/report`, { method: "HEAD" });

    const text = async (response: { arrayBuffer(): Promise<ArrayBuffer> }): Promise<string> => new TextDecoder().decode(new Uint8Array(await response.arrayBuffer()));
    assert.deepEqual(Object.fromEntries([...csv.headers])["content-type"], "text/csv");
    assert.equal(await text(csv), "example");
    assert.equal(exists.status, 204);
    assert.equal(await text(exists), "");
  } finally {
    await server.close();
  }
});
