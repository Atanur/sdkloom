// A credential config field is text or a provider function, an operation's skip leaves SDK-wide middleware out, ctx.state
// has the atomic setIfAbsent and deleteIf, and the default transport takes client certificates. The text of the generated
// code is always checked; compiling and running it needs a .NET SDK (not installed everywhere).

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { extract, get, middleware, model, sdk, t } from "@sdkloom/core";
import { generateCSharp } from "../src/index.ts";

const KIT_DIR = join(import.meta.dirname, "..", "..", "..", "kits", "csharp");
const root = mkdtempSync(join(tmpdir(), "sdkloom-csharp-credential-"));
after(() => rmSync(root, { recursive: true, force: true }));

const Thing = model("Thing", { name: t.string() });

const tag = middleware("tag", {}, async (req, next, _ctx) => next(req.withHeader("x-tag", "1")));
const bearer = middleware("bearer", { auth: true, config: { token: t.credential({ doc: "Bearer token." }), region: t.optional(t.string()) } }, async (req, next, ctx) => {
  if (ctx.state.setIfAbsent("lease", "held", { ttlMs: 1000 })) {
    ctx.state.deleteIf("lease", "held");
  }
  return next(req.withHeader("authorization", `Bearer ${ctx.config.token}`));
});

const definition = sdk("Things", {
  servers: { production: "https://things.example.com" },
  use: [tag, bearer],
  operations: {
    getThing: get("/things/{id}", { path: { id: t.string() }, returns: Thing }),
    health: get("/health", { skip: [tag], returns: Thing }),
    open: get("/open", { auth: [], returns: Thing }),
  },
});

function generate(): ReadonlyMap<string, string> {
  const { ir, middlewareSources } = extract(definition);
  const manifest = JSON.parse(readFileSync(join(KIT_DIR, "kit.json"), "utf8")) as { name: string; version: string; supports: string };
  const files = readdirSync(join(KIT_DIR, "src", "Runtime"))
    .filter((path) => path.endsWith(".cs"))
    .sort()
    .map((path) => ({ path, text: readFileSync(join(KIT_DIR, "src", "Runtime", path), "utf8") }));
  return generateCSharp({
    ir,
    kit: { name: manifest.name, version: manifest.version, supports: manifest.supports, files },
    packageId: "Acme.Things",
    namespace: "Acme.Things",
    version: "1.0.0",
    sdkloomVersion: "0.1.0",
    source: "sdk/index.ts",
    middlewareSources,
  }).files;
}

test("a credential option is a Credential, resolved by the kit, and an operation spec lists what it skips", () => {
  const files = generate();
  const client = files.get("Client.cs") ?? "";
  const middlewares = files.get("Middleware.cs") ?? "";

  assert.match(client, /public Credential Token \{ get; set; \} = "";/);
  assert.match(client, /public string\? Region \{ get; set; \}/);
  assert.match(client, /MiddlewareEntry\.Of\("bearer", Middlewares\.bearer, new\[\] \{ P\("region", [^\n]*\) \}, new KeyValuePair<string, Credential\?>\[\] \{ new KeyValuePair<string, Credential\?>\("token", settings\.Token\) \}\)/);
  assert.match(client, /new string\[\] \{\}, skip: new string\[\] \{ "tag" \}\);/);
  assert.match(client, /new string\[\] \{\}, skip: new string\[\] \{ "bearer" \}\);/);
  assert.equal(client.match(/skip: new string/g)?.length, 2, "only health and open have a skip");
  assert.match(middlewares, /ctx\.State\.SetIfAbsent\("lease", \(\(Json\)"held"\), 1000L\)/);
  assert.match(middlewares, /ctx\.State\.DeleteIf\("lease", "held"\);/);
  assert.match(client, /settings\.Transport \?\? new HttpClientTransport\(settings\.ClientCertificates, settings\.TrustedRoots\)/);
  assert.match(files.get("README.md") ?? "", /\| Token \| `Credential` \| yes \|/);
  assert.match(files.get("README.md") ?? "", /\| ClientCertificates \| `X509Certificate2Collection\?` \|/);
});

const DOTNET = process.env["SDKLOOM_DOTNET"] ?? (existsSync(join(homedir(), ".dotnet", "dotnet")) ? join(homedir(), ".dotnet", "dotnet") : "dotnet");
const VERSIONS = spawnSync(DOTNET, ["--list-sdks"], { encoding: "utf8" }).stdout?.match(/^\d+/gm)?.filter((major, index, all) => ["8", "10"].includes(major) && all.indexOf(major) === index) ?? [];
const ENV = { ...process.env, DOTNET_NOLOGO: "1", DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_SKIP_FIRST_TIME_EXPERIENCE: "1" };

const PROGRAM = `using System;
using System.Security.Cryptography.X509Certificates;
using System.Threading.Tasks;
using Acme.Things;
using Acme.Things.Runtime;
using Acme.Things.Testing;

public static class Program
{
    private static void Expect(bool ok, string what)
    {
        if (!ok) throw new Exception(what);
    }

    public static async Task Main()
    {
        var (fixedClient, fixedMock) = MockClient.Create(new Options { Token = "static" });
        fixedMock.GetThing.Returns(Examples.Thing());
        await fixedClient.GetThingAsync("1");
        var first = fixedMock.GetThing.Calls()[0];
        Expect(first.Header("authorization") == "Bearer static", "a text credential is sent as it is");
        Expect(first.Header("x-tag") == "1", "SDK-wide middleware runs");

        var count = 0;
        var provided = new Credential(token => Task.FromResult("v" + (++count)));
        var (client, mock) = MockClient.Create(new Options { Token = provided });
        mock.GetThing.Returns(Examples.Thing());
        mock.Health.Returns(Examples.Thing());
        mock.Open.Returns(Examples.Thing());
        await client.GetThingAsync("1");
        await client.GetThingAsync("2");
        Expect(mock.GetThing.Calls()[0].Header("authorization") == "Bearer v1" && mock.GetThing.Calls()[1].Header("authorization") == "Bearer v2", "the provider runs before every request");
        Expect(provided.ToString() == "[REDACTED]", "a credential is redacted");
        Expect(new Options { Token = provided }.ToString().Contains("[REDACTED]"), "Options redacts a credential");

        await client.HealthAsync();
        var health = mock.Health.Calls()[0];
        Expect(health.Header("x-tag") == null && health.Header("authorization") == "Bearer v3", "skip leaves tag out and keeps bearer");
        await client.OpenAsync();
        Expect(mock.Open.Calls()[0].Header("x-tag") == "1", "an operation without skip runs everything");

        var (broken, brokenMock) = MockClient.Create(new Options { Token = new Credential(token => throw new InvalidOperationException("vault down")) });
        brokenMock.GetThing.Returns(Examples.Thing());
        try
        {
            await broken.GetThingAsync("1");
            throw new Exception("a failing provider must fail the call");
        }
        catch (SdkException error)
        {
            Expect(error.Message.Contains("bearer") && error.Message.Contains("token") && error.Message.Contains("vault down"), error.Message);
        }

        var (placeholder, placeholderMock) = MockClient.Create();
        placeholderMock.GetThing.Returns(Examples.Thing());
        await placeholder.GetThingAsync("1");
        Expect(placeholderMock.GetThing.Calls()[0].Header("authorization") == "Bearer test", "an empty required credential gets the placeholder");

        var state = new State(new FakeClock());
        Expect(state.SetIfAbsent("k", Json.Str("a"), 10) && !state.SetIfAbsent("k", Json.Str("b")), "SetIfAbsent stores once");
        state.DeleteIf("k", "other");
        Expect(state.Get("k").AsString() == "a", "DeleteIf keeps a different value");
        state.DeleteIf("k", "a");
        Expect(state.Get("k").IsNull && state.SetIfAbsent("k", Json.Str("c")), "DeleteIf removes the expected value");

        var mutual = new Client(new Options { Token = "x", ClientCertificates = new X509Certificate2Collection(), TrustedRoots = new X509Certificate2Collection() });
        Expect(mutual != null, "a client with client certificates and trusted roots builds");
        Console.WriteLine("ok");
    }
}
`;

for (const version of VERSIONS) {
  test(`the generated SDK resolves credentials, honours skip and keeps atomic state (.NET ${version})`, () => {
    const dir = join(root, `net${version}`);
    const write = (base: string, files: ReadonlyMap<string, string>): void => {
      for (const [path, text] of files) {
        mkdirSync(dirname(join(base, path)), { recursive: true });
        writeFileSync(join(base, path), text);
      }
    };
    write(join(dir, "sdk"), generate());
    write(
      join(dir, "app"),
      new Map([
        ["App.csproj", `<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net${version}.0</TargetFramework><Nullable>enable</Nullable><TreatWarningsAsErrors>true</TreatWarningsAsErrors></PropertyGroup>\n  <ItemGroup><ProjectReference Include="../sdk/Acme.Things.csproj" /></ItemGroup>\n</Project>\n`],
        ["Program.cs", PROGRAM],
        ["global.json", `{"sdk":{"version":"${version}.0.100","rollForward":"latestFeature"}}`],
        ["nuget.config", '<?xml version="1.0" encoding="utf-8"?><configuration><packageSources><clear /></packageSources></configuration>'],
      ]),
    );
    const run = spawnSync(DOTNET, ["run"], { cwd: join(dir, "app"), encoding: "utf8", env: ENV });

    assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
    assert.equal(run.stdout.trim(), "ok");
  });
}
