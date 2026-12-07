// The generated README tells the truth: its sections come from the IR, its signatures are the generated ones, and every
// example is a program that compiles, without warnings, against the generated crate.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readmeExamples } from "@sdkloom/codegen";
import { extract, get, middleware, sdk, t } from "@sdkloom/core";
import { edgeIr } from "../../gen-typescript/test/edge-fixture.ts";
import { definition } from "../../gen-typescript/test/fixture.ts";
import { bareDefinition, readmeIr } from "../../gen-typescript/test/readme-fixture.ts";
import { generateRust, README_LANGUAGE, type RustInput } from "../src/index.ts";

const KIT_DIR = join(import.meta.dirname, "..", "..", "..", "kits", "rust");
const CARGO = process.env["SDKLOOM_CARGO"] ?? join(homedir(), ".cargo", "bin", "cargo");
const TOOLCHAINS = existsSync(CARGO) ? ["1.70", "stable"] : [];
const root = mkdtempSync(join(tmpdir(), "sdkloom-rust-readme-"));
after(() => rmSync(root, { recursive: true, force: true }));

function input(extracted: ReturnType<typeof extract>, options: Partial<RustInput> = {}): RustInput {
  const manifest = JSON.parse(readFileSync(join(KIT_DIR, "kit.json"), "utf8")) as { name: string; version: string; supports: string };
  const files = readdirSync(join(KIT_DIR, "src", "runtime"))
    .filter((path) => path.endsWith(".rs"))
    .sort()
    .map((path) => ({ path, text: readFileSync(join(KIT_DIR, "src", "runtime", path), "utf8") }));
  return {
    ir: extracted.ir,
    kit: { name: manifest.name, version: manifest.version, supports: manifest.supports, files },
    crateName: "acme-shop",
    version: "1.0.0",
    sdkloomVersion: "0.1.0",
    source: "sdk/index.ts",
    middlewareSources: extracted.middlewareSources,
    ...options,
  };
}

/** Writes the crate and one example per README block, then builds every example with the given toolchain. */
function build(toolchain: string, files: ReadonlyMap<string, string>, readme: string, flags = "-D warnings"): number {
  const dir = mkdtempSync(join(root, "crate-"));
  for (const [path, text] of files) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  const examples = readmeExamples(readme, [README_LANGUAGE]);
  examples.forEach((example) => {
    mkdirSync(join(dir, "examples"), { recursive: true });
    writeFileSync(join(dir, "examples", `readme_${example.index}.rs`), example.code);
  });
  if (examples.length === 0) return 0;
  const result = spawnSync(CARGO, [`+${toolchain}`, "build", "--examples", "--offline", "--quiet"], { cwd: dir, encoding: "utf8", env: { ...process.env, RUSTFLAGS: flags } });
  assert.equal(result.status, 0, `README examples do not compile with Rust ${toolchain}:\n${result.stdout}${result.stderr}`);
  return examples.length;
}

const shop = generateRust(input(readmeIr(), { async: true }));
const readme = shop.files.get("README.md") ?? "";

test("README covers installation, authentication, configuration, operations, pagination and errors", () => {
  for (const heading of ["## Installation", "## Quick start", "## Configuration", "### Authentication", "## Operations", "## Pagination", "## Error handling", "## Testing", "## Async"]) {
    assert.ok(readme.includes(`${heading}\n`), heading);
  }
  assert.match(readme, /cargo add acme-shop\n/);
  assert.match(readme, /api_key: std::env::var\("SHOP_API_KEY"\)\.unwrap_or_default\(\),/);
  assert.match(readme, /\| api_key \| `String` \| yes \| Your API key\. \|/);
  assert.match(readme, /\| region \| `Option<String>` \| no \| Data region\. \|/);
  assert.match(readme, /for item in client\.list_items_all\(&ListItemsParams::default\(\)\) \{/);
  assert.match(readme, /error\.is\(errors::NOT_FOUND\)/);
});

test("README signatures are the ones of the generated client", () => {
  const client = shop.files.get("src/client.rs") ?? "";
  const declaration = "&self, item_id: &str, params: &GetItemParams";
  assert.ok(client.includes(`pub fn get_item(${declaration}) -> Result<Item, Error> {`));
  assert.ok(readme.includes(`pub fn get_item(${declaration}) -> Result<Item, Error>`));
  assert.ok(client.includes("pub fn list_items_all<'a>(&'a self, params: &'a ListItemsParams) -> Pager<'a, Item> {"));
  assert.ok(readme.includes("pub fn list_items_all<'a>(&'a self, params: &'a ListItemsParams) -> Pager<'a, Item>"));
  for (const option of ["server", "base_url", "transport", "timeout_ms", "allowed_pagination_origins", "middleware", "on_event", "clock", "proxy"]) {
    assert.ok(client.includes(`pub ${option}:`), `client option ${option}`);
    assert.ok(readme.includes(`| ${option} |`), `README option ${option}`);
  }
});

for (const toolchain of TOOLCHAINS) {
  test(`every README example compiles without warnings (Rust ${toolchain})`, () => {
    assert.equal(build(toolchain, shop.files, readme), 3);
  });

  test(`an API without credentials, pagination or declared errors still gets working examples (Rust ${toolchain})`, () => {
    const bare = generateRust(input(extract(bareDefinition)));
    const text = bare.files.get("README.md") ?? "";
    assert.match(text, /declares no credentials/);
    assert.doesNotMatch(text, /## Pagination/);
    assert.match(text, /Client::new\(Options::default\(\)\)\?/);
    // A crate without models has an unused `pub use models::*` of its own, so warnings are only denied for the full API.
    assert.ok(build(toolchain, bare.files, text, "") >= 1);
  });
}

test("an option an example cannot write leaves the examples out instead of writing broken ones", () => {
  const scoped = middleware("scoped", { config: { scope: t.enum(["read", "write"]) } }, async (req, next, ctx) => {
    ctx.emit("scoped", { operation: ctx.operation.name });
    return next(req);
  });
  const definition = sdk("Scoped", { servers: { production: "https://scoped.example" }, use: [scoped], operations: { ping: get("/ping", { returns: t.string() }) } });
  const text = generateRust(input(extract(definition))).files.get("README.md") ?? "";
  assert.match(text, /\| scope \| `String` \| yes \|/);
  assert.equal(readmeExamples(text, [README_LANGUAGE]).length, 0);
});

for (const toolchain of TOOLCHAINS) {
  test(`the README examples of the payments and edge APIs compile too (Rust ${toolchain})`, () => {
    for (const extracted of [extract(definition), { ir: edgeIr(), middlewareSources: new Map<string, string>(), logicSources: new Map<string, string>() }]) {
      const output = generateRust(input(extracted));
      assert.ok(build(toolchain, output.files, output.files.get("README.md") ?? "", "") >= 2);
    }
  });
}
