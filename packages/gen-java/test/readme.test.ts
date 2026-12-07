// The generated README tells the truth: its sections come from the IR, its signatures are the generated ones, and every
// example is a class that compiles, without lint warnings, against the generated sources.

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
import { generateJava, README_LANGUAGE, type JavaInput } from "../src/index.ts";

const KIT_DIR = join(import.meta.dirname, "..", "..", "..", "kits", "java");
const RUNTIME_DIR = join(KIT_DIR, "src", "dev", "sdkloom", "runtime");
const root = mkdtempSync(join(tmpdir(), "sdkloom-java-readme-"));
after(() => rmSync(root, { recursive: true, force: true }));

function input(extracted: ReturnType<typeof extract>): JavaInput {
  const manifest = JSON.parse(readFileSync(join(KIT_DIR, "kit.json"), "utf8")) as { name: string; version: string; supports: string };
  const files = readdirSync(RUNTIME_DIR)
    .filter((path) => path.endsWith(".java"))
    .sort()
    .map((path) => ({ path, text: readFileSync(join(RUNTIME_DIR, path), "utf8") }));
  return {
    ir: extracted.ir,
    kit: { name: manifest.name, version: manifest.version, supports: manifest.supports, files, release: "11", transport: "JdkTransport" },
    javaPackage: "com.acme.shop",
    groupId: "com.acme",
    artifactId: "shop",
    version: "1.0.0",
    sdkloomVersion: "0.1.0",
    source: "sdk/index.ts",
    middlewareSources: extracted.middlewareSources,
  };
}

function javac(args: readonly string[]): void {
  const result = spawnSync("javac", ["--release", "11", "-Xlint:all", "-Werror", "-encoding", "UTF-8", ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, `javac failed:\n${result.stdout}${result.stderr}`);
}

/** Compiles the SDK, then every README example on its own against it. */
function compile(files: ReadonlyMap<string, string>, readme: string): number {
  const dir = mkdtempSync(join(root, "sdk-"));
  for (const [path, text] of files) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  const examples = readmeExamples(readme, [README_LANGUAGE]);
  if (examples.length === 0) return 0;
  const classes = join(dir, "classes");
  const sources = readdirSync(join(dir, "src"), { recursive: true }).filter((path) => path.endsWith(".java")).map((path) => join(dir, "src", path));
  javac(["-d", classes, ...sources]);
  for (const example of examples) {
    const file = join(dir, "readme", `example${example.index}`, "Example.java");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, example.code);
    javac(["-cp", classes, "-d", join(dir, "readme-classes", `example${example.index}`), file]);
  }
  return examples.length;
}

const shop = generateJava(input(readmeIr()));
const readme = shop.files.get("README.md") ?? "";

test("README covers installation, authentication, configuration, operations, pagination and errors", () => {
  for (const heading of ["## Installation", "## Quick start", "## Configuration", "### Authentication", "## Operations", "## Pagination", "## Error handling", "## Testing"]) {
    assert.ok(readme.includes(`${heading}\n`), heading);
  }
  assert.match(readme, /<artifactId>shop<\/artifactId>/);
  assert.match(readme, /implementation\("com\.acme:shop:1\.0\.0"\)/);
  assert.match(readme, /\.apiKey\(System\.getenv\("SHOP_API_KEY"\)\)/);
  assert.match(readme, /\| apiKey \| `String` \| yes \| Your API key\. \|/);
  assert.match(readme, /\| region \| `String` \| no \| Data region\. \|/);
  assert.match(readme, /for \(Item item : client\.listItemsAll\(\)\) \{/);
  assert.match(readme, /catch \(NotFoundException error\)/);
});

test("README signatures are the ones of the generated client", () => {
  const client = shop.files.get("src/main/java/com/acme/shop/ShopClient.java") ?? "";
  assert.ok(client.includes("public Item getItem(String itemId, GetItemParams params) {"));
  assert.ok(readme.includes("`public Item getItem(String itemId, GetItemParams params)`"));
  assert.ok(client.includes("public Iterable<Item> listItemsAll() {"));
  assert.ok(client.includes("public Iterable<Item> listItemsAll(ListItemsParams params) {"));
  assert.ok(readme.includes("`public Iterable<Item> listItemsAll()`"));
  assert.ok(readme.includes("`public Iterable<Item> listItemsAll(ListItemsParams params)`"));
  for (const option of ["server", "baseUrl", "transport", "timeoutMs", "middleware", "onEvent", "clock", "proxy", "sslContext", "allowPaginationOrigin"]) {
    assert.match(client, new RegExp(`public Builder ${option}\\(`), `client option ${option}`);
    assert.ok(readme.includes(`| ${option} |`), `README option ${option}`);
  }
});

test("every README example compiles for Java 11 without warnings", () => {
  assert.equal(compile(shop.files, readme), 3);
});

test("an API without credentials, pagination or declared errors still gets working examples", () => {
  const bare = generateJava(input(extract(bareDefinition)));
  const text = bare.files.get("README.md") ?? "";
  assert.match(text, /declares no credentials/);
  assert.doesNotMatch(text, /## Pagination/);
  assert.match(text, /BareClient client = BareClient\.builder\(\)\.build\(\);/);
  assert.ok(compile(bare.files, text) >= 1);
});

test("an option an example cannot write leaves the examples out instead of writing broken ones", () => {
  const scoped = middleware("scoped", { config: { scope: t.enum(["read", "write"]) } }, async (req, next, ctx) => {
    ctx.emit("scoped", { operation: ctx.operation.name });
    return next(req);
  });
  const definition = sdk("Scoped", { servers: { production: "https://scoped.example" }, use: [scoped], operations: { ping: get("/ping", { returns: t.string() }) } });
  const text = generateJava(input(extract(definition))).files.get("README.md") ?? "";
  assert.match(text, /\| scope \| `String` \| yes \|/);
  assert.equal(readmeExamples(text, [README_LANGUAGE]).length, 0);
});

test("the README examples of the payments and edge APIs are valid too", () => {
  for (const extracted of [extract(definition), { ir: edgeIr(), middlewareSources: new Map<string, string>(), logicSources: new Map<string, string>() }]) {
    const output = generateJava(input(extracted));
    assert.ok(compile(output.files, output.files.get("README.md") ?? "") >= 2);
  }
});
