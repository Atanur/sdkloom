// A generated C# model and Options never write a secret in ToString, and the kit hides credential headers and bodies.
// The text of the generated code is always checked; compiling and running it needs a .NET SDK (not installed everywhere).

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SENTINEL, secretIr } from "../../gen-typescript/test/secret-fixture.ts";
import { generateCSharp } from "../src/index.ts";

const KIT_DIR = join(import.meta.dirname, "..", "..", "..", "kits", "csharp");
const root = mkdtempSync(join(tmpdir(), "sdkloom-csharp-secret-"));
after(() => rmSync(root, { recursive: true, force: true }));

function generate(): ReadonlyMap<string, string> {
  const { ir, middlewareSources } = secretIr();
  const manifest = JSON.parse(readFileSync(join(KIT_DIR, "kit.json"), "utf8")) as { name: string; version: string; supports: string };
  const files = readdirSync(join(KIT_DIR, "src", "Runtime"))
    .filter((path) => path.endsWith(".cs"))
    .sort()
    .map((path) => ({ path, text: readFileSync(join(KIT_DIR, "src", "Runtime", path), "utf8") }));
  return generateCSharp({
    ir,
    kit: { name: manifest.name, version: manifest.version, supports: manifest.supports, files },
    packageId: "Acme.Vaults",
    namespace: "Acme.Vaults",
    version: "1.0.0",
    sdkloomVersion: "0.1.0",
    source: "sdk/index.ts",
    middlewareSources,
  }).files;
}

test("a model with secrets and Options write a ToString that redacts them", () => {
  const files = generate();
  const models = files.get("Models.cs") ?? "";
  const client = files.get("Client.cs") ?? "";

  assert.match(models, /public override string ToString\(\) => Redaction\.Describe\("Vault", \("Label", Label\), \("Token", Redaction\.Secret\(Token\)\), \("Backups", Redaction\.Secret\(Backups\)\), \("Extra", Redaction\.Secret\(Extra\)\)\);/);
  assert.match(client, /public override string ToString\(\) => Redaction\.Describe\("Options", \("ApiKey", Redaction\.Secret\(ApiKey\)\), \("Region", Region\), \("Server", Server\), \("BaseUrl", BaseUrl\), \("TimeoutMs", TimeoutMs\)\);/);
  assert.doesNotMatch(models, new RegExp(SENTINEL));
});

test("the vendored kit hides credential headers and keeps the response body out of an error message", () => {
  const files = generate();
  const http = files.get("Runtime/Http.cs") ?? "";
  const errors = files.get("Runtime/Errors.cs") ?? "";

  assert.match(http, /public static class Redaction/);
  for (const header of ["authorization", "cookie", "set-cookie", "proxy-authorization", "x-api-key"]) assert.match(http, new RegExp(`"${header}"`));
  assert.match(http, /public override string ToString\(\) => "HttpRequest \{/);
  assert.match(http, /public override string ToString\(\) => "HttpResponse \{/);
  assert.doesNotMatch(errors, /MessageBodyLength|ToJsonString\(\)/);
});

const DOTNET = process.env["SDKLOOM_DOTNET"] ?? (existsSync(join(homedir(), ".dotnet", "dotnet")) ? join(homedir(), ".dotnet", "dotnet") : "dotnet");
const VERSIONS = spawnSync(DOTNET, ["--list-sdks"], { encoding: "utf8" }).stdout?.match(/^\d+/gm)?.filter((major, index, all) => ["8", "10"].includes(major) && all.indexOf(major) === index) ?? [];
const ENV = { ...process.env, DOTNET_NOLOGO: "1", DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_SKIP_FIRST_TIME_EXPERIENCE: "1" };

const PROGRAM = `using System;
using System.Collections.Generic;
using System.Threading.Tasks;
using Acme.Vaults;
using Acme.Vaults.Runtime;
using Acme.Vaults.Testing;

public static class Program
{
    private const string Sentinel = ${JSON.stringify(SENTINEL)};

    private static void Hides(string what, object value)
    {
        var text = value.ToString() ?? "";
        if (text.Contains(Sentinel)) throw new Exception(what + " leaks: " + text);
        if (!text.Contains("[REDACTED]")) throw new Exception(what + " does not say it redacted: " + text);
    }

    public static async Task Main()
    {
        var options = new Options { ApiKey = Sentinel, Region = "eu" };
        Hides("options", options);
        if (!options.ToString().Contains("eu")) throw new Exception("options lost a plain field");

        var (client, mock) = MockClient.Create(options);
        var vault = Examples.Vault();
        vault.Label = "main";
        vault.Token = Sentinel;
        Hides("model", vault);
        Hides("interpolated model", $"{vault}");
        if (!vault.ToString().Contains("main") || vault.Token != Sentinel) throw new Exception("the model lost its data");

        mock.GetVault.Returns(vault);
        var got = await client.GetVaultAsync("1");
        if (got.Token != Sentinel) throw new Exception("the data changed");
        var call = mock.GetVault.Calls()[0];
        if (call.Header("authorization") != "Bearer " + Sentinel) throw new Exception("the credential was not sent");
        Hides("recorded request", call.WithHeader("X-API-KEY", Sentinel));

        var headers = new List<KeyValuePair<string, string>>();
        foreach (var name in new[] { "Authorization", "COOKIE", "Set-Cookie", "Proxy-Authorization", "X-API-KEY" })
        {
            headers.Add(new KeyValuePair<string, string>(name, Sentinel));
        }
        headers.Add(new KeyValuePair<string, string>("Accept", "application/json"));
        var response = new HttpResponse(401, headers, System.Text.Encoding.UTF8.GetBytes(Sentinel));
        Hides("response", response);
        if (!response.ToString().Contains("application/json")) throw new Exception("a plain header was hidden");

        var failure = new ApiException("ApiError", 401, Json.Str(Sentinel), response);
        if (failure.Message.Contains(Sentinel) || failure.ToString().Contains(Sentinel)) throw new Exception("the error leaks: " + failure);
        Console.WriteLine("ok");
    }
}
`;

for (const version of VERSIONS) {
  test(`the generated model, Options, request and error redact secrets (.NET ${version})`, () => {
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
        ["App.csproj", `<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net${version}.0</TargetFramework><Nullable>enable</Nullable><TreatWarningsAsErrors>true</TreatWarningsAsErrors></PropertyGroup>\n  <ItemGroup><ProjectReference Include="../sdk/Acme.Vaults.csproj" /></ItemGroup>\n</Project>\n`],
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
