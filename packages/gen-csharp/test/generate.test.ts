// The generated C# SDK compiles without warnings on .NET 8 and 10 and behaves against its own mocks and the harness.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { extract } from "@sdkloom/core";
import { edgeIr } from "../../gen-typescript/test/edge-fixture.ts";
import { definition } from "../../gen-typescript/test/fixture.ts";
import { defaultNamespace, emitHarness, generateCSharp, type CSharpInput } from "../src/index.ts";

const KIT_DIR = join(import.meta.dirname, "..", "..", "..", "kits", "csharp");

function input(middleware?: string): CSharpInput {
  const { ir, middlewareSources } = extract(definition);
  const manifest = JSON.parse(readFileSync(join(KIT_DIR, "kit.json"), "utf8")) as { name: string; version: string; supports: string };
  const files = readdirSync(join(KIT_DIR, "src", "Runtime"))
    .filter((path) => path.endsWith(".cs"))
    .sort()
    .map((path) => ({ path, text: readFileSync(join(KIT_DIR, "src", "Runtime", path), "utf8") }));
  return {
    ir,
    kit: { name: manifest.name, version: manifest.version, supports: manifest.supports, files },
    packageId: "Acme.Payments",
    namespace: "Acme.Payments",
    version: "1.2.3",
    sdkloomVersion: "0.1.0",
    source: "sdk/index.ts",
    middlewareSources,
    ...(middleware === undefined ? {} : { middleware }),
  };
}

const DOTNET = process.env["SDKLOOM_DOTNET"] ?? (existsSync(join(homedir(), ".dotnet", "dotnet")) ? join(homedir(), ".dotnet", "dotnet") : "dotnet");
const VERSIONS = spawnSync(DOTNET, ["--list-sdks"], { encoding: "utf8" }).stdout?.match(/^\d+/gm)?.filter((major, index, all) => ["8", "10"].includes(major) && all.indexOf(major) === index) ?? [];
const root = mkdtempSync(join(tmpdir(), "sdkloom-csharp-"));
after(() => rmSync(root, { recursive: true, force: true }));

function write(dir: string, files: ReadonlyMap<string, string>): void {
  for (const [path, text] of files) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

const ENV = { ...process.env, DOTNET_NOLOGO: "1", DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_SKIP_FIRST_TIME_EXPERIENCE: "1" };

/** A console project on net<version>.0 using the SDK in ../sdk, with that SDK version pinned and NuGet off. */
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

function dotnet(dir: string, args: readonly string[], stdin?: string): { status: number | null; stdout: string; output: string } {
  const result = spawnSync(DOTNET, args, { cwd: dir, encoding: "utf8", input: stdin ?? "", env: ENV });
  return { status: result.status, stdout: result.stdout, output: `${result.stdout}${result.stderr}` };
}

test("generates the project, the vendored kit under the SDK's namespace, errors, mocks and no package references", () => {
  const files = generateCSharp(input()).files;

  for (const path of ["Acme.Payments.csproj", "Client.cs", "Models.cs", "Errors.cs", "Middleware.cs", "Testing.cs", "Runtime/Http.cs", "README.md"]) {
    assert.ok(files.has(path), path);
  }
  assert.match(files.get("Runtime/Http.cs") ?? "", /^namespace Acme\.Payments\.Runtime$/m);
  assert.doesNotMatch(files.get("Acme.Payments.csproj") ?? "", /PackageReference/);
  assert.match(files.get("Acme.Payments.csproj") ?? "", /<TargetFramework>netstandard2\.1<\/TargetFramework>/);
  assert.match(files.get("README.md") ?? "", /netstandard2\.1 \(tested with \.NET 8 and 10; also runs on .*untested\)/);
  assert.deepEqual([...generateCSharp(input()).files], [...generateCSharp(input()).files], "generation is deterministic");
});

test("the project documents itself, can be strong-named and enables the trim and AOT analyzers only where they exist", () => {
  const project = generateCSharp(input()).files.get("Acme.Payments.csproj") ?? "";

  assert.match(project, /<GenerateDocumentationFile>true<\/GenerateDocumentationFile>/);
  assert.match(project, /<NoWarn>\$\(NoWarn\);CS1591<\/NoWarn>/);
  assert.match(project, /<PropertyGroup Condition="'\$\(AssemblyOriginatorKeyFile\)' != ''">\s*<SignAssembly>true<\/SignAssembly>/);
  assert.match(project, /<PropertyGroup Condition="\$\(\[MSBuild\]::IsTargetFrameworkCompatible\('\$\(TargetFramework\)', 'net8\.0'\)\)">\s*<IsTrimmable>true<\/IsTrimmable>\s*<IsAotCompatible>true<\/IsAotCompatible>/);
  // Nothing outside the conditional groups sets the analyzers, which netstandard2.1 does not support.
  assert.doesNotMatch(project.replace(/<PropertyGroup Condition[\s\S]*?<\/PropertyGroup>/g, ""), /IsTrimmable|IsAotCompatible|SignAssembly/);
});

test("names are checked and namespaces come from package ids", () => {
  assert.equal(defaultNamespace("acme-payments.sdk"), "Acme.Payments.Sdk");
  assert.throws(() => generateCSharp({ ...input(), packageId: "Not A Package" }), /invalid NuGet package id/);
  assert.throws(() => generateCSharp({ ...input(), namespace: "Acme..Payments" }), /invalid C# namespace/);
});

test("docs split on every line terminator, so a description cannot inject C# code", () => {
  const base = input();
  const text = "First\nSecond\u2028Third\u0085Fourth\u2029Fifth\nclass Evil { }";
  const ir = {
    ...base.ir,
    doc: text,
    types: base.ir.types.map((named, index) => (index === 0 ? { ...named, doc: text } : named)),
    operations: base.ir.operations.map((operation, index) => (index === 0 ? { ...operation, doc: text } : operation)),
  };
  const files = generateCSharp({ ...base, ir }).files;

  assert.match(files.get("README.md") ?? "", /First\nSecond\nThird\nFourth\nFifth\nclass Evil \{ \}/);
  assert.match(files.get("Models.cs") ?? "", /\/\/\/ First\n(?: *\/\/\/ (?:Second|Third|Fourth|Fifth)\n)+ *\/\/\/ class Evil \{ \}/);
  for (const path of ["README.md", "Models.cs", "Client.cs", "Middleware.cs"]) {
    assert.doesNotMatch(files.get(path) ?? "", /[\u0085\u2028\u2029]/, path);
  }
});

test("native middleware in custom/csharp/Middleware.cs replaces the transpiled one", () => {
  const custom = 'public static Task<HttpResponse> bearer(HttpRequest req, Next next, Context ctx) => next(req.WithHeader("authorization", "Token x"));\n';
  const text = generateCSharp(input(custom)).files.get("Middleware.cs") ?? "";

  assert.equal(text.match(/Task<HttpResponse> bearer\(/g)?.length, 1);
  assert.match(text, /Copied from custom\/csharp\/Middleware\.cs/);
});

const PROGRAM = `using System;
using System.Linq;
using System.Threading.Tasks;
using Acme.Payments;
using Acme.Payments.Runtime;
using Acme.Payments.Testing;

#pragma warning disable CS0618

public sealed class FixedTracer : ITracer
{
    private readonly string _traceparent;

    public FixedTracer(string traceparent)
    {
        _traceparent = traceparent;
    }

    public ISpan StartSpan(string name, System.Collections.Generic.IReadOnlyDictionary<string, string> attributes) => new FixedSpan(_traceparent);

    private sealed class FixedSpan : ISpan
    {
        public FixedSpan(string traceparent)
        {
            Traceparent = traceparent;
        }

        public string? Traceparent { get; }

        public void End(SpanResult result)
        {
        }
    }
}

public static class Program
{
    private static void Check(bool ok, string what)
    {
        if (!ok)
        {
            throw new Exception(what);
        }
    }

    public static async Task Main()
    {
        var (client, mock) = MockClient.Create();
        var order = Examples.Order();
        order.Id = "o1";
        order.Amount = 10.50m;
        mock.GetOrder.Returns(order);
        var got = await client.GetOrderAsync("o 1", new GetOrderParams { Expand = new[] { "a" } });
        Check(got.Id == "o1" && got.Amount.ToString(System.Globalization.CultureInfo.InvariantCulture) == "10.50", "get");
        var call = mock.GetOrder.Calls()[0];
        Check(call.Url.EndsWith("/orders/o%201?expand=a"), call.Url);
        Check(call.Header("authorization") == "Bearer test", "auth");

        mock.Transport.Route("GET", "/orders/{id}").ReplyJson(200, Json.Parse("{\\"id\\":\\"2\\",\\"amount\\":\\"1\\",\\"currency\\":\\"EUR\\",\\"tags\\":[],\\"created-at\\":\\"2026-01-01T00:00:00Z\\",\\"brandNew\\":1,\\"method\\":{\\"type\\":\\"crypto\\",\\"wallet\\":\\"w\\"}}"));
        var forward = await client.GetOrderAsync("2");
        Check(forward.Currency == "EUR" && forward.ExtraFields.Any(field => field.Key == "brandNew"), "forward");
        Check(forward.Method is UnknownPaymentMethod unknown && unknown.Tag == "crypto", "unknown variant");

        (client, mock) = MockClient.Create();
        mock.GetOrder.Fails(503).Then().Returns(Examples.Order());
        await client.GetOrderAsync("3");
        Check(string.Join(",", mock.Events().Select(item => item.Name)) == "request.start,retry,request.retry,request.end", "retry");

        // SDKL-OBS-003: OnEvent combined with +=, OnEvents and a tracer
        var first = new System.Collections.Generic.List<string>();
        var second = new System.Collections.Generic.List<string>();
        var third = new System.Collections.Generic.List<string>();
        var options = new Options { OnEvents = new EventListener[] { (name, fields) => third.Add(name) }, Tracer = new FixedTracer("00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01") };
        options.OnEvent += (name, fields) => first.Add(name);
        options.OnEvent += (name, fields) => second.Add(name);
        var (traced, tracedMock) = MockClient.Create(options);
        tracedMock.GetOrder.Returns(Examples.Order());
        await traced.GetOrderAsync("5");
        Check(string.Join(",", first) == "request.start,request.end" && string.Join(",", second) == string.Join(",", first) && string.Join(",", third) == string.Join(",", first), "listeners");
        Check(tracedMock.GetOrder.Calls()[0].Header("traceparent") == "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01", "traceparent");

        mock.CreateOrder.Fails(422, Json.Parse("{\\"message\\":\\"bad\\"}"));
        try
        {
            await client.CreateOrderAsync(new NewOrder { Amount = 1.00m, Currency = "TRY" });
            Check(false, "no error");
        }
        catch (InvalidException error)
        {
            Check(error.Status == 422 && error.Name == "Invalid" && error.Body.Get("message")?.AsString() == "bad", "invalid");
        }

        mock.DownloadReceipt.ReturnsBytes(new byte[] { 1, 2 });
        Check((await client.DownloadReceiptAsync("1")).Length == 2, "bytes");
        mock.CountOrders.Returns(3);
        Check(await client.CountOrdersAsync() == 3, "count");
        mock.DeleteOrder.ReturnsNothing();
        await client.DeleteOrderAsync("1");
        var raw = await client.Raw.CountOrdersAsync();
        Check(raw.Data == 3 && raw.Response.Status == 200, "raw");
        Console.Write("ok");
    }
}
`;

const PLAN = {
  mode: "scenarios",
  cases: [
    { id: "get", op: "getOrder", args: { id: "o 1", expand: ["a"] }, config: { apiKey: "k" }, answers: [{ status: 200, json: { id: "o1", amount: "1", currency: "EUR", tags: [], "created-at": "2026-01-01T00:00:00Z", method: { type: "card", last4: "1" } } }] },
    { id: "invalid", op: "createOrder", args: { body: { amount: "1", currency: "TRY" } }, answers: [{ status: 422, json: { message: "bad" } }] },
  ],
};

for (const version of VERSIONS) {
  test(`the generated SDK compiles without warnings and works against its mocks and the harness (.NET ${version})`, () => {
    const dir = join(root, `net${version}`);
    write(join(dir, "sdk"), generateCSharp(input()).files);
    app(join(dir, "app"), version, PROGRAM);
    app(join(dir, "harness"), version, emitHarness(input().ir, "Acme.Payments"));

    const run = dotnet(join(dir, "app"), ["run"]);
    assert.equal(run.status, 0, run.output);
    assert.equal(run.stdout.trim(), "ok");

    const harness = dotnet(join(dir, "harness"), ["run"], JSON.stringify(PLAN));
    assert.equal(harness.status, 0, harness.output);
    const [get, invalid] = JSON.parse(harness.stdout) as { outcome: { ok: boolean; error?: string; value?: { id: string } }; received: { url: string; headers: Record<string, string> } }[];
    assert.equal(get?.outcome.value?.id, "o1", harness.stdout);
    assert.equal(get?.received.url, "/orders/o%201?expand=a");
    assert.equal(get?.received.headers["authorization"], "Bearer k");
    assert.equal(invalid?.outcome.error, "Invalid");
  });
}

if (VERSIONS.length > 0) {
  test("the edge fixture generates code and a harness that compile without warnings", () => {
    const ir = edgeIr();
    const dir = join(root, "edge");
    write(join(dir, "sdk"), generateCSharp({ ...input(), ir, middlewareSources: new Map() }).files);
    app(join(dir, "harness"), VERSIONS.at(-1) ?? "10", emitHarness(ir, "Acme.Payments"));
    const built = dotnet(join(dir, "harness"), ["build"]);
    assert.equal(built.status, 0, built.output);
  });
}
