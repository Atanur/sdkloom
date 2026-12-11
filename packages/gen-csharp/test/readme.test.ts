// The generated README tells the truth: its sections come from the IR, its signatures are the generated ones, and every
// example is a program that compiles, without warnings, against the generated library (when a .NET SDK is installed).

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
import { generateCSharp, README_LANGUAGE, type CSharpInput } from "../src/index.ts";

const KIT_DIR = join(import.meta.dirname, "..", "..", "..", "kits", "csharp");
const DOTNET = process.env["SDKLOOM_DOTNET"] ?? (existsSync(join(homedir(), ".dotnet", "dotnet")) ? join(homedir(), ".dotnet", "dotnet") : "dotnet");
const VERSIONS = spawnSync(DOTNET, ["--list-sdks"], { encoding: "utf8" }).stdout?.match(/^\d+/gm)?.filter((major, index, all) => ["8", "10"].includes(major) && all.indexOf(major) === index) ?? [];
const ENV = { ...process.env, DOTNET_NOLOGO: "1", DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_SKIP_FIRST_TIME_EXPERIENCE: "1" };
const root = mkdtempSync(join(tmpdir(), "sdkloom-csharp-readme-"));
after(() => rmSync(root, { recursive: true, force: true }));

function input(extracted: ReturnType<typeof extract>): CSharpInput {
  const manifest = JSON.parse(readFileSync(join(KIT_DIR, "kit.json"), "utf8")) as { name: string; version: string; supports: string };
  const files = readdirSync(join(KIT_DIR, "src", "Runtime"))
    .filter((path) => path.endsWith(".cs"))
    .sort()
    .map((path) => ({ path, text: readFileSync(join(KIT_DIR, "src", "Runtime", path), "utf8") }));
  return {
    ir: extracted.ir,
    kit: { name: manifest.name, version: manifest.version, supports: manifest.supports, files },
    packageId: "Acme.Shop",
    namespace: "Acme.Shop",
    version: "1.0.0",
    sdkloomVersion: "0.1.0",
    source: "sdk/index.ts",
    middlewareSources: extracted.middlewareSources,
  };
}

function write(dir: string, files: ReadonlyMap<string, string>): void {
  for (const [path, text] of files) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

/** Builds each README example as a console project on .NET <version> that uses the generated library. */
function build(version: string, files: ReadonlyMap<string, string>, readme: string): number {
  const dir = mkdtempSync(join(root, `net${version}-`));
  write(join(dir, "sdk"), files);
  const examples = readmeExamples(readme, [README_LANGUAGE]);
  for (const example of examples) {
    const app = join(dir, `example${example.index}`);
    write(
      app,
      new Map([
        ["App.csproj", `<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net${version}.0</TargetFramework><Nullable>enable</Nullable><TreatWarningsAsErrors>true</TreatWarningsAsErrors></PropertyGroup>\n  <ItemGroup><ProjectReference Include="../sdk/Acme.Shop.csproj" /></ItemGroup>\n</Project>\n`],
        ["Program.cs", example.code],
        ["global.json", `{"sdk":{"version":"${version}.0.100","rollForward":"latestFeature"}}`],
        ["nuget.config", '<?xml version="1.0" encoding="utf-8"?><configuration><packageSources><clear /></packageSources></configuration>'],
      ]),
    );
    const result = spawnSync(DOTNET, ["build"], { cwd: app, encoding: "utf8", env: ENV });
    assert.equal(result.status, 0, `README example ${example.index} does not compile on .NET ${version}:\n${result.stdout}${result.stderr}`);
  }
  return examples.length;
}

const shop = generateCSharp(input(readmeIr()));
const readme = shop.files.get("README.md") ?? "";

test("README covers installation, authentication, configuration, operations, pagination and errors", () => {
  for (const heading of ["## Installation", "## Quick start", "## Configuration", "### Authentication", "## Operations", "## Pagination", "## Error handling", "## Testing"]) {
    assert.ok(readme.includes(`${heading}\n`), heading);
  }
  assert.match(readme, /dotnet add package Acme\.Shop --version 1\.0\.0/);
  assert.match(readme, /ApiKey = Environment\.GetEnvironmentVariable\("SHOP_API_KEY"\) \?\? "",/);
  assert.match(readme, /\| ApiKey \| `string` \| yes \| Your API key\. \|/);
  assert.match(readme, /\| Region \| `string\?` \| no \| Data region\. \|/);
  assert.match(readme, /await foreach \(var item in client\.ListItemsAllAsync\(\)\)/);
  assert.match(readme, /catch \(NotFoundException error\)/);
  assert.match(readme, /netstandard2\.1 \(tested with \.NET 8 and 10; also runs on .*untested\)/);
});

test("README signatures are the ones of the generated client", () => {
  const client = shop.files.get("Client.cs") ?? "";
  const signature = "Task<Item> GetItemAsync(string itemId, GetItemParams parameters, CallOptions? options = null, CancellationToken cancellationToken = default)";
  assert.ok(client.includes(`public async ${signature} =>`));
  assert.ok(readme.includes(`\`${signature}\``));
  const all = "IAsyncEnumerable<Item> ListItemsAllAsync(ListItemsParams? parameters = null, CancellationToken cancellationToken = default)";
  assert.ok(client.includes(`public ${all} =>`));
  assert.ok(readme.includes(`\`${all}\``));
  for (const option of ["Server", "BaseUrl", "Transport", "TimeoutMs", "AllowedPaginationOrigins", "Middleware", "OnEvent", "Clock"]) {
    assert.match(client, new RegExp(`public [^ ]+ ${option} \\{ get; set; \\}`), `client option ${option}`);
    assert.ok(readme.includes(`| ${option} |`), `README option ${option}`);
  }
});

for (const version of VERSIONS) {
  test(`every README example compiles without warnings (.NET ${version})`, () => {
    assert.equal(build(version, shop.files, readme), 3);
  });

  test(`an API without credentials, pagination or declared errors still gets working examples (.NET ${version})`, () => {
    const bare = generateCSharp(input(extract(bareDefinition)));
    const text = bare.files.get("README.md") ?? "";
    assert.ok(build(version, bare.files, text) >= 1);
  });
}

test("an API without credentials, pagination or declared errors still gets examples", () => {
  const bare = generateCSharp(input(extract(bareDefinition)));
  const text = bare.files.get("README.md") ?? "";
  assert.match(text, /declares no credentials/);
  assert.doesNotMatch(text, /## Pagination/);
  assert.match(text, /var client = new Client\(new Options\(\)\);/);
  assert.match(text, /var result = await client\.PingAsync\(\);/);
});

test("an option an example cannot write leaves the examples out instead of writing broken ones", () => {
  const scoped = middleware("scoped", { config: { scope: t.enum(["read", "write"]) } }, async (req, next, ctx) => {
    ctx.emit("scoped", { operation: ctx.operation.name });
    return next(req);
  });
  const definition = sdk("Scoped", { servers: { production: "https://scoped.example" }, use: [scoped], operations: { ping: get("/ping", { returns: t.string() }) } });
  const text = generateCSharp(input(extract(definition))).files.get("README.md") ?? "";
  assert.match(text, /\| Scope \| `string` \| yes \|/);
  assert.equal(readmeExamples(text, [README_LANGUAGE]).length, 0);
});

for (const version of VERSIONS) {
  test(`the README examples of the payments and edge APIs compile too (.NET ${version})`, () => {
    for (const extracted of [extract(definition), { ir: edgeIr(), middlewareSources: new Map<string, string>(), logicSources: new Map<string, string>() }]) {
      const output = generateCSharp(input(extracted));
      assert.ok(build(version, output.files, output.files.get("README.md") ?? "") >= 2);
    }
  });
}
