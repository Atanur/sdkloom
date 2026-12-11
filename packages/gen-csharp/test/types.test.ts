// The types fixture (issue #30): recursive types, unknown, date, uuid, bytes in JSON and oneOf with object variants and an
// Unknown fallback. The string-level tests always run; the compile and round-trip tests need .NET and are skipped without it.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { typesIr } from "../../gen-typescript/test/types-fixture.ts";
import { emitHarness, generateCSharp, type CSharpInput } from "../src/index.ts";

const KIT_DIR = join(import.meta.dirname, "..", "..", "..", "kits", "csharp");

function input(): CSharpInput {
  const manifest = JSON.parse(readFileSync(join(KIT_DIR, "kit.json"), "utf8")) as { name: string; version: string; supports: string };
  const files = readdirSync(join(KIT_DIR, "src", "Runtime"))
    .filter((path) => path.endsWith(".cs"))
    .sort()
    .map((path) => ({ path, text: readFileSync(join(KIT_DIR, "src", "Runtime", path), "utf8") }));
  return {
    ir: typesIr(),
    kit: { name: manifest.name, version: manifest.version, supports: manifest.supports, files },
    packageId: "Acme.Payments",
    namespace: "Acme.Payments",
    version: "1.2.3",
    sdkloomVersion: "0.1.0",
    source: "sdk/index.ts",
    middlewareSources: new Map(),
  };
}

const files = generateCSharp(input()).files;
const models = files.get("Models.cs") ?? "";
const client = files.get("Client.cs") ?? "";
const testing = files.get("Testing.cs") ?? "";

test("date, datetime and uuid fields are strings checked when read, bytes are base64 and unknown is any JSON value", () => {
  assert.match(models, /public string On \{ get; set; \} = "";/);
  assert.match(models, /On = Decode\.Required\(json, "on", path, Decode\.DateString\)/);
  assert.match(models, /At = Decode\.Required\(json, "at", path, Decode\.DateTimeString\)/);
  assert.match(models, /Id = Decode\.Required\(json, "id", path, Decode\.UuidString\)/);
  assert.match(models, /Due = Decode\.OptionalRef\(json, "due", path, Decode\.DateString\)/);
  assert.match(models, /Owner = Decode\.Required\(json, "owner", path, Decode\.NullableRef<string>\(Decode\.UuidString\)\)/);
  assert.match(models, /History = Decode\.Required\(json, "history", path, \(v, p\) => Decode\.List\(v, p, Decode\.DateTimeString\)\)/);
  assert.match(models, /public byte\[\] Blob \{ get; set; \}/);
  assert.match(models, /Blob = Decode\.Required\(json, "blob", path, Decode\.Bytes\)/);
  assert.match(models, /\("blob", Encode\.Bytes\(Blob\)\)/);
  assert.match(models, /Blobs = Decode\.OptionalRef\(json, "blobs", path, \(v, p\) => Decode\.List\(v, p, Decode\.Bytes\)\)/);
  assert.match(models, /public Json Data \{ get; set; \} = Json\.Null;/);
  assert.match(models, /Data = Decode\.Required\(json, "data", path, Decode\.UnknownNotNull\)/);
  assert.match(models, /\("data", Data\)/);
  assert.match(models, /Items = Decode\.Required\(json, "items", path, \(v, p\) => Decode\.List\(v, p, Decode\.Unknown\)\)/);
  assert.match(models, /Extra = Decode\.Required\(json, "extra", path, \(v, p\) => Decode\.Map\(v, p, Decode\.Unknown\)\)/);
  assert.match(models, /public Maybe<Json\?> MaybeValue \{ get; set; \}/);
  assert.match(models, /MaybeValue = Decode\.Optional\(json, "maybe", path, Decode\.NullableRef<Json>\(Decode\.Unknown\)\)/);
  // Sending never validates: a date is written as the string it holds.
  assert.match(models, /\("on", Json\.Str\(On\)\)/);
});

test("a field named like a member every model has gets a Value suffix", () => {
  assert.match(models, /public string EqualsValue \{ get; set; \}/);
  assert.match(models, /EqualsValue = Decode\.Required\(json, "equals", path, Decode\.String\)/);
});

test("recursive models are classes held by reference, so every field is plain", () => {
  assert.match(models, /public IReadOnlyList<Tree> Children \{ get; set; \} = Array\.Empty<Tree>\(\);/);
  assert.match(models, /public Tree\? Next \{ get; set; \}/);
  assert.match(models, /public Maybe<Tree\?> Parent \{ get; set; \}/);
  assert.match(models, /public Folder\? Folder \{ get; set; \}/);
  assert.match(models, /Left = Decode\.Required\(json, "left", path, global::Acme\.Payments\.Expr\.FromJson\)/);
});

test("a oneOf reads an object by the first variant whose required fields are all present and keeps the rest as Unknown", () => {
  assert.match(models, /if \(json\.Get\("field"\) != null && json\.Get\("equals"\) != null\)\s*\{\s*return FromCondition\(global::Acme\.Payments\.Condition\.FromJson\(json, path\)\);/);
  assert.match(models, /if \(json\.Get\("op"\) != null && json\.Get\("clauses"\) != null\)\s*\{\s*return FromGroup\(/);
  assert.match(models, /if \(json\.Get\("id"\) != null && json\.Get\("email"\) != null\)\s*\{\s*return FromUser\(/);
  assert.match(models, /if \(json\.Get\("id"\) != null && json\.Get\("members"\) != null\)\s*\{\s*return FromTeam\(/);
  assert.match(models, /public sealed class Unknown\b/);
  assert.match(models, /public static Clause FromUnknown\(Json raw\) => new Clause\(null, null, new Unknown\(raw\)\);/);
  assert.match(models, /default:\s*return FromUnknown\(json\);/);
  assert.match(models, /if \(UnknownValue != null\)\s*\{\s*return UnknownValue\.Raw;/);
  assert.match(models, /return Condition\.ToJson\(\);/);
  // JSON null is not a oneOf value, so a required oneOf field with null still fails.
  assert.match(models, /case JsonKind\.Null:\s*throw Decode\.OneOfMismatch/);
});

test("a oneOf is an operation body and result, also in a list", () => {
  assert.match(client, /Task<RawResult<Clause>> SearchAsync\(Clause body,/);
  assert.match(client, /new CallArgs\(None, None, None, Js\.Utf8\(body\.ToJson\(\)\.ToJsonString\(\)\)\)/);
  assert.match(client, /new RawResult<Clause>\(Clause\.FromJson\(response\.Json\(\), "\$"\), response\)/);
  assert.match(client, /Task<RawResult<IReadOnlyList<Clause>>> SearchManyAsync\(IReadOnlyList<Clause> body,/);
  assert.match(client, /Decode\.List\(v, p, Clause\.FromJson\)/);
  assert.match(client, /new RawResult<Principal>\(Principal\.FromJson\(response\.Json\(\), "\$"\), response\)/);
});

test("unknown is a whole body and result as a Json value, and date and uuid parameters are sent as strings", () => {
  assert.match(client, /Task<RawResult<Json>> GetRawAsync\(/);
  assert.match(client, /new RawResult<Json>\(Decode\.Unknown\(response\.Json\(\), "\$"\), response\)/);
  assert.match(client, /PutRawAsync\(Json body,/);
  assert.match(client, /Js\.Utf8\(body\.ToJsonString\(\)\)/);
  assert.match(client, /P\("id", Json\.Str\(id\)\)/);
  assert.match(client, /public string\? Since \{ get; set; \}/);
});

test("examples and mocks are finite for recursive types and use the fixed example values", () => {
  assert.match(testing, /Id = "00000000-0000-4000-8000-000000000000"/);
  assert.match(testing, /On = "2026-01-01"/);
  assert.match(testing, /At = "2026-01-01T00:00:00Z"/);
  assert.match(testing, /Blob = Array\.Empty<byte>\(\)/);
  assert.match(testing, /Data = Json\.Null/);
  assert.match(testing, /Files = Array\.Empty<global::Acme\.Payments\.File>\(\)/);
  assert.match(testing, /public static global::Acme\.Payments\.IExpr Expr\(\) => Literal\(\);/);
  assert.match(testing, /public static global::Acme\.Payments\.Clause Clause\(\) => global::Acme\.Payments\.Clause\.FromCondition\(Condition\(\)\);/);
});

test("the kit has the new scalar codecs", () => {
  const scalars = files.get("Runtime/Scalars.cs") ?? "";
  for (const name of ["DateTimeString", "DateString", "UuidString", "Bytes", "Unknown", "UnknownNotNull"]) assert.match(scalars, new RegExp(`public static \\S+ ${name}\\(`));
  assert.match(scalars, /Convert\.ToBase64String/);
});

test("generation is deterministic", () => {
  assert.deepEqual([...generateCSharp(input()).files], [...generateCSharp(input()).files]);
});

test("a variant that would take the name of the Unknown case fails generation", () => {
  const base = input();
  const unknown = { name: "Unknown", type: { kind: "object" as const, fields: [{ name: "x", type: { kind: "primitive" as const, name: "string" as const }, optional: false, nullable: false }] } };
  const clause = base.ir.types.find((named) => named.name === "Clause");
  assert.ok(clause !== undefined && clause.type.kind === "oneOf");
  const types = base.ir.types.map((named) => (named.name === "Clause" && named.type.kind === "oneOf" ? { ...named, type: { ...named.type, variants: [{ kind: "ref" as const, name: "Unknown" }, ...named.type.variants] } } : named));
  assert.throws(() => generateCSharp({ ...base, ir: { ...base.ir, types: [...types, unknown] } }), /Unknown/);
});

const DOTNET = process.env["SDKLOOM_DOTNET"] ?? (existsSync(join(homedir(), ".dotnet", "dotnet")) ? join(homedir(), ".dotnet", "dotnet") : "dotnet");
const VERSIONS = spawnSync(DOTNET, ["--list-sdks"], { encoding: "utf8" }).stdout?.match(/^\d+/gm)?.filter((major, index, all) => ["8", "10"].includes(major) && all.indexOf(major) === index) ?? [];
const root = mkdtempSync(join(tmpdir(), "sdkloom-csharp-types-"));
after(() => rmSync(root, { recursive: true, force: true }));

function write(dir: string, tree: ReadonlyMap<string, string>): void {
  for (const [path, text] of tree) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

function app(dir: string, version: string, main: string): void {
  write(
    dir,
    new Map([
      ["App.csproj", `<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net${version}.0</TargetFramework><Nullable>enable</Nullable><TreatWarningsAsErrors>true</TreatWarningsAsErrors></PropertyGroup>\n  <ItemGroup><ProjectReference Include="../sdk/Acme.Payments.csproj" /></ItemGroup>\n</Project>\n`],
      ["Program.cs", main],
      ["global.json", `{"sdk":{"version":"${version}.0.100","rollForward":"latestFeature"}}`],
      ["nuget.config", '<?xml version="1.0" encoding="utf-8"?><configuration><packageSources><clear /></packageSources></configuration>'],
    ]),
  );
}

function dotnet(dir: string, args: readonly string[]): { status: number | null; stdout: string; output: string } {
  const env = { ...process.env, DOTNET_NOLOGO: "1", DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_SKIP_FIRST_TIME_EXPERIENCE: "1" };
  const result = spawnSync(DOTNET, args, { cwd: dir, encoding: "utf8", input: "", env });
  return { status: result.status, stdout: result.stdout, output: `${result.stdout}${result.stderr}` };
}

const PROGRAM = `using System;
using Acme.Payments;
using Acme.Payments.Runtime;

public static class Program
{
    private static void Check(bool ok, string what)
    {
        if (!ok)
        {
            throw new Exception("failed: " + what);
        }
    }

    private static void Fails(Action action, string what)
    {
        try
        {
            action();
        }
        catch (DecodeException)
        {
            return;
        }

        throw new Exception("no decode error: " + what);
    }

    public static void Main()
    {
        var tree = "{\\"label\\":\\"a\\",\\"children\\":[{\\"label\\":\\"b\\",\\"children\\":[],\\"next\\":{\\"label\\":\\"c\\",\\"children\\":[]}}],\\"parent\\":null}";
        var decodedTree = Tree.FromJson(Json.Parse(tree), "$");
        Check(decodedTree.Children[0].Next!.Label == "c", "tree");
        Check(decodedTree.ToJson().ToJsonString() == tree, "tree round trip");

        var sample = "{\\"on\\":\\"2024-02-29\\",\\"at\\":\\"2026-01-01T00:00:00Z\\",\\"id\\":\\"ABCDEF01-2345-6789-abcd-ef0123456789\\",\\"data\\":{\\"x\\":[1,null]},\\"maybe\\":null,\\"items\\":[null,1,\\"a\\"],\\"extra\\":{\\"k\\":{\\"z\\":1.50}},\\"blob\\":\\"AQI=\\",\\"blobs\\":[\\"AQID\\"],\\"due\\":\\"2026-01-01\\",\\"owner\\":null,\\"history\\":[]}";
        var decodedSample = Sample.FromJson(Json.Parse(sample), "$");
        Check(decodedSample.Blob.Length == 2 && decodedSample.Items.Count == 3 && decodedSample.Items[0].IsNull, "sample");
        Check(decodedSample.ToJson().ToJsonString() == sample, "sample round trip");
        Fails(() => Sample.FromJson(Json.Parse(sample.Replace("2024-02-29", "2023-02-29")), "$"), "bad date");
        Fails(() => Sample.FromJson(Json.Parse(sample.Replace("ABCDEF01", "ABCDEF0")), "$"), "bad uuid");
        Fails(() => Sample.FromJson(Json.Parse(sample.Replace("AQI=", "-_8=")), "$"), "bad base64");
        Fails(() => Sample.FromJson(Json.Parse(sample.Replace("\\"data\\":{\\"x\\":[1,null]}", "\\"data\\":null")), "$"), "null for a required unknown");

        var condition = "{\\"field\\":\\"a\\",\\"equals\\":\\"b\\"}";
        Check(Clause.FromJson(Json.Parse(condition), "$").IsCondition, "condition");
        var group = "{\\"op\\":\\"and\\",\\"clauses\\":[" + condition + ",{\\"zzz\\":1}]}";
        var decodedGroup = Clause.FromJson(Json.Parse(group), "$");
        Check(decodedGroup.IsGroup && decodedGroup.Group!.Clauses[1].IsUnknown, "group");
        Check(decodedGroup.ToJson().ToJsonString() == group, "group round trip");
        var other = Clause.FromJson(Json.Parse("[1,2]"), "$");
        Check(other.IsUnknown && other.ToJson().ToJsonString() == "[1,2]", "unknown kind");
        Check(Clause.FromJson(Json.Parse("{\\"op\\":\\"and\\"}"), "$").IsUnknown, "missing required key");
        Fails(() => Clause.FromJson(Json.Null, "$"), "null oneOf");

        Check(Principal.FromJson(Json.Parse("\\"x\\""), "$").IsString, "string principal");
        Check(Principal.FromJson(Json.Parse("5"), "$").IsUnknown, "number principal");

        var folder = Folder.FromJson(Json.Parse("{\\"name\\":\\"f\\",\\"files\\":[{\\"name\\":\\"x\\",\\"folder\\":null}]}"), "$");
        Check(folder.Files[0].Folder == null, "file folder");
        var sum = Expr.FromJson(Json.Parse("{\\"op\\":\\"sum\\",\\"left\\":{\\"op\\":\\"lit\\",\\"value\\":1},\\"right\\":{\\"op\\":\\"lit\\",\\"value\\":2}}"), "$");
        Check(sum is Sum { Left: Literal }, "sum");
        Console.Write("ok");
    }
}
`;

for (const version of VERSIONS) {
  test(`the types fixture generates code and a harness that compile without warnings and round-trip (.NET ${version})`, () => {
    const dir = join(root, `net${version}`);
    write(join(dir, "sdk"), generateCSharp(input()).files);
    app(join(dir, "app"), version, PROGRAM);
    app(join(dir, "harness"), version, emitHarness(input().ir, "Acme.Payments"));

    const run = dotnet(join(dir, "app"), ["run"]);
    assert.equal(run.status, 0, run.output);
    assert.equal(run.stdout.trim(), "ok");
    const built = dotnet(join(dir, "harness"), ["build"]);
    assert.equal(built.status, 0, built.output);
  });
}
