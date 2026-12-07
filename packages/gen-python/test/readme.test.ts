// The generated README tells the truth: its sections come from the IR, its signatures are the generated ones, and every
// example imports what exists and calls the client the way its signatures allow.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readmeExamples } from "@sdkloom/codegen";
import { extract, get, middleware, sdk, t } from "@sdkloom/core";
import { edgeIr } from "../../gen-typescript/test/edge-fixture.ts";
import { definition } from "../../gen-typescript/test/fixture.ts";
import { bareDefinition, readmeIr } from "../../gen-typescript/test/readme-fixture.ts";
import { generatePython, README_LANGUAGE, type PythonInput } from "../src/index.ts";

const KIT_DIR = join(import.meta.dirname, "..", "..", "..", "kits", "python");
const root = mkdtempSync(join(tmpdir(), "sdkloom-py-readme-"));
after(() => rmSync(root, { recursive: true, force: true }));

function input(extracted: ReturnType<typeof extract>, options: Partial<PythonInput> = {}): PythonInput {
  const manifest = JSON.parse(readFileSync(join(KIT_DIR, "kit.json"), "utf8")) as { name: string; version: string; supports: string };
  const files = readdirSync(join(KIT_DIR, "src", "sdkloom_runtime"))
    .filter((path) => path.endsWith(".py"))
    .sort()
    .map((path) => ({ path, text: readFileSync(join(KIT_DIR, "src", "sdkloom_runtime", path), "utf8") }));
  return {
    ir: extracted.ir,
    kit: { name: manifest.name, version: manifest.version, supports: manifest.supports, files, syntax: "py3" },
    packageName: "acme-shop",
    module: "acme_shop",
    version: "1.0.0",
    sdkloomVersion: "0.1.0",
    source: "sdk/index.ts",
    middlewareSources: extracted.middlewareSources,
    ...options,
  };
}

/** Imports the example's names, then binds every literal call of the client to the real signature. */
const CHECK = `
import ast, inspect, sys
root, path = sys.argv[1], sys.argv[2]
sys.path.insert(0, root)
tree = ast.parse(open(path).read(), path)
scope = {}
for node in ast.walk(tree):
    if isinstance(node, (ast.Import, ast.ImportFrom)):
        exec(compile(ast.Module([node], []), path, "exec"), scope)

def value(node):
    try:
        return ast.literal_eval(node)
    except ValueError:
        return "placeholder"

classes = {}
for node in ast.walk(tree):
    if isinstance(node, ast.Assign) and isinstance(node.value, ast.Call) and isinstance(node.value.func, ast.Name) and node.value.func.id in scope:
        target = node.targets[0]
        if isinstance(target, ast.Name):
            classes[target.id] = scope[node.value.func.id]
            inspect.signature(scope[node.value.func.id]).bind(**{k.arg: value(k.value) for k in node.value.keywords})
checked = 0
for node in ast.walk(tree):
    if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and isinstance(node.func.value, ast.Name) and node.func.value.id in classes:
        method = getattr(classes[node.func.value.id], node.func.attr)
        inspect.signature(method).bind(None, *[value(a) for a in node.args], **{k.arg: value(k.value) for k in node.keywords})
        checked += 1
print(checked)
`;

function check(files: ReadonlyMap<string, string>, readme: string): number {
  const dir = join(root, String(Math.random()).slice(2));
  for (const [path, text] of files) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  const examples = readmeExamples(readme, [README_LANGUAGE]);
  let calls = 0;
  for (const example of examples) {
    const file = join(dir, `readme_example_${example.index}.py`);
    writeFileSync(file, example.code);
    const result = spawnSync("python3", ["-I", "-c", CHECK, dir, file], { encoding: "utf8" });
    assert.equal(result.status, 0, `README example ${example.index} fails:\n${example.code}\n${result.stderr}`);
    calls += Number(result.stdout.trim());
  }
  return calls;
}

const shop = readmeIr();
const output = generatePython(input(shop, { async: true }));
const readme = output.files.get("README.md") ?? "";

test("README covers installation, authentication, configuration, operations, pagination and errors", () => {
  for (const heading of ["## Installation", "## Quick start", "## Configuration", "### Authentication", "## Operations", "## Pagination", "## Error handling", "## Testing", "## Async"]) {
    assert.ok(readme.includes(`${heading}\n`), heading);
  }
  assert.match(readme, /pip install acme-shop/);
  assert.match(readme, /client = ShopClient\(api_key=os\.environ\["SHOP_API_KEY"\]\)/);
  assert.match(readme, /\| api_key \| `str` \| yes \| Your API key\. \|/);
  assert.match(readme, /\| region \| `str` \| no \| Data region\. \|/);
  assert.match(readme, /for item in client\.list_items_all\(\):/);
  assert.match(readme, /except NotFoundError as error:/);
});

test("README signatures are the ones of the generated client", () => {
  const client = output.files.get("acme_shop/client.py") ?? "";
  const signature = "item_id: str, *, revision: int, options: Optional[CallOptions] = None) -> Item";
  assert.ok(client.includes(`def get_item(self, ${signature}:`));
  assert.ok(readme.includes(`client.get_item(${signature}`));
  assert.ok(client.includes("def list_items_all(self, *, cursor: str = UNSET, limit: int = UNSET, options: Optional[CallOptions] = None) -> Iterator[Item]:"));
  assert.ok(readme.includes("client.list_items_all(*, cursor: str = UNSET, limit: int = UNSET, options: Optional[CallOptions] = None)"));
  for (const option of ["server", "base_url", "transport", "timeout_ms", "allowed_pagination_origins", "middleware", "on_event", "clock", "proxy", "ssl_context"]) {
    assert.ok(client.includes(`${option}:`), `client option ${option}`);
    assert.ok(readme.includes(`| ${option} |`), `README option ${option}`);
  }
});

test("every README example imports what exists and calls the client as its signatures allow", () => {
  assert.ok(check(output.files, readme) >= 4);
});

test("an API without credentials, pagination or declared errors still gets working examples", () => {
  const bare = generatePython(input(extract(bareDefinition)));
  const text = bare.files.get("README.md") ?? "";
  assert.match(text, /declares no credentials/);
  assert.doesNotMatch(text, /## Pagination/);
  assert.match(text, /client = BareClient\(\)/);
  assert.match(text, /result = client\.ping\(\)/);
  assert.ok(check(bare.files, text) >= 1);
});

test("an option an example cannot write leaves the examples out instead of writing broken ones", () => {
  const scoped = middleware("scoped", { config: { scope: t.enum(["read", "write"]) } }, async (req, next, ctx) => {
    ctx.emit("scoped", { operation: ctx.operation.name });
    return next(req);
  });
  const definition = sdk("Scoped", { servers: { production: "https://scoped.example" }, use: [scoped], operations: { ping: get("/ping", { returns: t.string() }) } });
  const text = generatePython(input(extract(definition))).files.get("README.md") ?? "";
  assert.match(text, /\| scope \| `str` \| yes \|/);
  assert.equal(readmeExamples(text, [README_LANGUAGE]).length, 0);
});

test("the README examples of the payments and edge APIs are valid too", () => {
  for (const extracted of [extract(definition), { ir: edgeIr(), middlewareSources: new Map<string, string>(), logicSources: new Map<string, string>() }]) {
    const output = generatePython(input(extracted));
    assert.ok(check(output.files, output.files.get("README.md") ?? "") >= 2);
  }
});
