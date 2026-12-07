// The generated README tells the truth: its sections come from the IR, its signatures are the generated ones, and every
// example is a main package that builds and vets against the generated module.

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
import { generateGo, README_LANGUAGE, type GoInput } from "../src/index.ts";

const KIT_DIR = join(import.meta.dirname, "..", "..", "..", "kits", "go");
const root = mkdtempSync(join(tmpdir(), "sdkloom-go-readme-"));
after(() => rmSync(root, { recursive: true, force: true }));

function input(extracted: ReturnType<typeof extract>): GoInput {
  const manifest = JSON.parse(readFileSync(join(KIT_DIR, "kit.json"), "utf8")) as { name: string; version: string; supports: string };
  const files = readdirSync(join(KIT_DIR, "src", "sdkruntime"))
    .filter((path) => path.endsWith(".go"))
    .sort()
    .map((path) => ({ path, text: readFileSync(join(KIT_DIR, "src", "sdkruntime", path), "utf8") }));
  return {
    ir: extracted.ir,
    kit: { name: manifest.name, version: manifest.version, supports: manifest.supports, files },
    module: "example.com/acme/shop",
    packageName: "shop",
    version: "1.0.0",
    sdkloomVersion: "0.1.0",
    source: "sdk/index.ts",
    middlewareSources: extracted.middlewareSources,
  };
}

/** Writes the module and one main package per README example, then builds and vets all of them. */
function build(files: ReadonlyMap<string, string>, readme: string): number {
  const dir = mkdtempSync(join(root, "module-"));
  for (const [path, text] of files) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  const examples = readmeExamples(readme, [README_LANGUAGE]);
  examples.forEach((example) => {
    mkdirSync(join(dir, "readme", `example${example.index}`), { recursive: true });
    writeFileSync(join(dir, "readme", `example${example.index}`, "main.go"), example.code);
  });
  if (examples.length === 0) return 0;
  const env = { ...process.env, GOTOOLCHAIN: "local", GOFLAGS: "-mod=mod", GOPROXY: "off", GOWORK: "off" };
  for (const command of ["build", "vet"]) {
    const result = spawnSync("go", [command, "./readme/..."], { cwd: dir, encoding: "utf8", env });
    assert.equal(result.status, 0, `README examples fail go ${command}:\n${result.stdout}${result.stderr}`);
  }
  return examples.length;
}

const shop = generateGo(input(readmeIr()));
const readme = shop.files.get("README.md") ?? "";

test("README covers installation, authentication, configuration, operations, pagination and errors", () => {
  for (const heading of ["## Installation", "## Quick start", "## Configuration", "### Authentication", "## Operations", "## Pagination", "## Error handling", "## Testing"]) {
    assert.ok(readme.includes(`${heading}\n`), heading);
  }
  assert.match(readme, /go get example\.com\/acme\/shop\n/);
  assert.match(readme, /APIKey: os\.Getenv\("SHOP_API_KEY"\),/);
  assert.match(readme, /\| APIKey \| `string` \| yes \| Your API key\. \|/);
  assert.match(readme, /\| Region \| `sdkruntime\.Opt\[string\]` \| no \| Data region\. \|/);
  assert.match(readme, /pager := client\.ListItemsAll\(ctx, shop\.ListItemsParams\{\}\)/);
  assert.match(readme, /case errors\.As\(err, &declared\):/);
});

test("README signatures are the ones of the generated client", () => {
  const client = shop.files.get("client.go") ?? "";
  const declaration = "ctx context.Context, itemID string, params GetItemParams, opts ...sdkruntime.CallOption";
  assert.ok(client.includes(`func (c *Client) GetItem(${declaration}) (Item, error) {`));
  assert.ok(readme.includes(`func (c *Client) GetItem(${declaration}) (Item, error)`));
  assert.ok(client.includes("func (c *Client) ListItemsAll(ctx context.Context, params ListItemsParams, opts ...sdkruntime.CallOption) *sdkruntime.Pager[Item] {"));
  assert.ok(readme.includes("func (c *Client) ListItemsAll(ctx context.Context, params ListItemsParams, opts ...sdkruntime.CallOption) *sdkruntime.Pager[Item]"));
  for (const option of ["Server", "BaseURL", "Transport", "TimeoutMs", "AllowedPaginationOrigins", "Middleware", "OnEvent", "Clock", "Proxy", "TLSConfig"]) {
    assert.match(client, new RegExp(`^\\t${option} `, "m"), `client option ${option}`);
    assert.ok(readme.includes(`| ${option} |`), `README option ${option}`);
  }
});

test("every README example builds and vets against the generated module", () => {
  assert.equal(build(shop.files, readme), 3);
});

test("an API without credentials, pagination or declared errors still gets working examples", () => {
  const bare = generateGo(input(extract(bareDefinition)));
  const text = bare.files.get("README.md") ?? "";
  assert.match(text, /declares no credentials/);
  assert.doesNotMatch(text, /## Pagination/);
  assert.match(text, /shop\.NewClient\(shop\.Options\{\}\)/);
  assert.ok(build(bare.files, text) >= 1);
});

test("an option an example cannot write leaves the examples out instead of writing broken ones", () => {
  const scoped = middleware("scoped", { config: { scope: t.enum(["read", "write"]) } }, async (req, next, ctx) => {
    ctx.emit("scoped", { operation: ctx.operation.name });
    return next(req);
  });
  const definition = sdk("Scoped", { servers: { production: "https://scoped.example" }, use: [scoped], operations: { ping: get("/ping", { returns: t.string() }) } });
  const text = generateGo(input(extract(definition))).files.get("README.md") ?? "";
  assert.match(text, /\| Scope \| `string` \| yes \|/);
  assert.equal(readmeExamples(text, [README_LANGUAGE]).length, 0);
});

test("the README examples of the payments and edge APIs are valid too", () => {
  for (const extracted of [extract(definition), { ir: edgeIr(), middlewareSources: new Map<string, string>(), logicSources: new Map<string, string>() }]) {
    const output = generateGo(input(extracted));
    assert.ok(build(output.files, output.files.get("README.md") ?? "") >= 2);
  }
});
