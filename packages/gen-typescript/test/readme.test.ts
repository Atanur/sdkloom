// The generated README tells the truth: its sections come from the IR, its signatures are the generated ones, and every
// example type-checks, strictly, against the generated sources.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readmeExamples } from "@sdkloom/codegen";
import { extract, get, middleware, sdk, t } from "@sdkloom/core";
import { generateTypeScript, README_LANGUAGE } from "../src/index.ts";
import { edgeIr } from "./edge-fixture.ts";
import { definition, loadKit } from "./fixture.ts";
import { bareDefinition, readmeIr } from "./readme-fixture.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
const root = mkdtempSync(join(tmpdir(), "sdkloom-ts-readme-"));
after(() => rmSync(root, { recursive: true, force: true }));

function generate(extracted: ReturnType<typeof extract>) {
  return generateTypeScript({ ...extracted, kit: loadKit(), packageName: "@acme/shop", version: "1.0.0", sdkloomVersion: "0.1.0", source: "sdk/index.ts" });
}

/** Writes the package and one file per README example, then type-checks them all with the strictest settings. */
function typeCheck(files: ReadonlyMap<string, string>, readme: string): number {
  const dir = mkdtempSync(join(root, "pkg-"));
  for (const [path, text] of files) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  const examples = readmeExamples(readme, [README_LANGUAGE]);
  examples.forEach((example) => writeFileSync(join(dir, `readme-example-${example.index}.ts`), example.code));
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        noEmit: true,
        target: "es2022",
        lib: ["es2022"],
        module: "nodenext",
        moduleResolution: "nodenext",
        types: [],
        allowImportingTsExtensions: true,
        erasableSyntaxOnly: true,
        verbatimModuleSyntax: true,
        exactOptionalPropertyTypes: true,
        noUncheckedIndexedAccess: true,
        noUnusedLocals: true,
        noImplicitReturns: true,
      },
      files: [join(REPO, "types", "node.d.ts")],
      include: ["src/**/*.ts", "readme-example-*.ts"],
    }),
  );
  const result = spawnSync(join(REPO, "node_modules", ".bin", "tsc"), ["-p", join(dir, "tsconfig.json")], { encoding: "utf8" });
  assert.equal(result.status, 0, `README examples do not type-check:\n${result.stdout}${result.stderr}`);
  return examples.length;
}

const shop = generate(readmeIr());
const readme = shop.files.get("README.md") ?? "";

test("README covers installation, authentication, configuration, operations, pagination and errors", () => {
  for (const heading of ["## Installation", "## Quick start", "## Configuration", "### Authentication", "## Operations", "## Pagination", "## Error handling", "## Testing"]) {
    assert.ok(readme.includes(`${heading}\n`), heading);
  }
  assert.match(readme, /npm install @acme\/shop/);
  assert.match(readme, /apiKey: process\.env\["SHOP_API_KEY"\] \?\? "",/);
  assert.match(readme, /\| apiKey \| `string` \| yes \| Your API key\. \|/);
  assert.match(readme, /\| region \| `string` \| no \| Data region\. \|/);
  assert.match(readme, /for await \(const item of client\.listItemsAll\(\{\}\)\)/);
  assert.match(readme, /error instanceof NotFoundError/);
});

test("README signatures are the ones of the generated client", () => {
  const client = shop.files.get("src/client.ts") ?? "";
  assert.ok(client.includes("async getItem(args: GetItemArgs, options?: CallOptions): Promise<Item> {"));
  assert.ok(readme.includes("`getItem(args: GetItemArgs, options?: CallOptions): Promise<Item>`"));
  assert.ok(client.includes("export type GetItemArgs = {"));
  assert.ok(readme.includes("`GetItemArgs = { itemId: string; revision: number }`"));
  assert.ok(client.includes("listItemsAll(args: ListItemsArgs, options?: CallOptions): AsyncGenerator<Item, void, undefined> {"));
  assert.ok(readme.includes("`listItemsAll(args: ListItemsArgs, options?: CallOptions)`"));
  for (const option of ["server", "baseUrl", "transport", "timeoutMs", "allowedPaginationOrigins", "middleware", "onEvent", "clock"]) {
    assert.ok(client.includes(`readonly ${option}?:`), `client option ${option}`);
    assert.ok(readme.includes(`| ${option} |`), `README option ${option}`);
  }
});

test("every README example type-checks against the generated sources", () => {
  assert.ok(typeCheck(shop.files, readme) === 4);
});

test("an API without credentials, pagination or declared errors still gets working examples", () => {
  const bare = generate(extract(bareDefinition));
  const text = bare.files.get("README.md") ?? "";
  assert.match(text, /declares no credentials/);
  assert.doesNotMatch(text, /## Pagination/);
  assert.match(text, /new BareClient\(\{\}\)/);
  assert.ok(typeCheck(bare.files, text) >= 1);
});

test("an option an example cannot write leaves the examples out instead of writing broken ones", () => {
  const scoped = middleware("scoped", { config: { scope: t.enum(["read", "write"]) } }, async (req, next, ctx) => {
    ctx.emit("scoped", { operation: ctx.operation.name });
    return next(req);
  });
  const definition = sdk("Scoped", { servers: { production: "https://scoped.example" }, use: [scoped], operations: { ping: get("/ping", { returns: t.string() }) } });
  const text = generate(extract(definition)).files.get("README.md") ?? "";
  assert.match(text, /\| scope \| `"read" \\\| "write" \\\| \(string & \{\}\)` \| yes \|/);
  assert.equal(readmeExamples(text, [README_LANGUAGE]).filter((example) => example.code.includes("new ScopedClient")).length, 0);
});

test("the README examples of the payments and edge APIs type-check too", () => {
  for (const extracted of [extract(definition), { ir: edgeIr(), middlewareSources: new Map<string, string>(), logicSources: new Map<string, string>() }]) {
    const output = generate(extracted);
    assert.ok(typeCheck(output.files, output.files.get("README.md") ?? "") >= 2);
  }
});
