// End-to-end for the C# target: an author adds targets.csharp, builds, tests (native C# tests too) and publishes to a
// fake NuGet.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { run } from "../src/run.ts";
import { failedIn, passedIn } from "./matrix.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const root = mkdtempSync(join(REPO, ".tmp", "csharp-"));
after(() => rmSync(root, { recursive: true, force: true }));
const env = process.env as Record<string, string | undefined>;

async function sdkloom(...argv: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, { cwd: root, out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out, err };
}

function write(path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

function edit(path: string, change: (text: string) => string): void {
  const file = join(root, path);
  writeFileSync(file, change(readFileSync(file, "utf8")));
}

function concat(chunks: readonly Uint8Array[]): Uint8Array {
  const result = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
  chunks.reduce((offset, chunk) => {
    result.set(chunk, offset);
    return offset + chunk.length;
  }, 0);
  return result;
}

const CSHARP_TEST = `using System;
using System.Threading.Tasks;
using Petstore.Sdk;
using Petstore.Sdk.Testing;

public static class PetsTests
{
    public static async Task GetPetSendsTheApiKey()
    {
        var (client, mock) = MockClient.Create(new Options { ApiKey = "secret" });
        var pet = Examples.Pet();
        pet.Name = "Rex";
        mock.GetPet.Returns(pet);

        var got = await client.GetPetAsync("p1");

        if (got.Name != "Rex" || mock.GetPet.Calls()[0].Header("authorization") != "Bearer secret")
        {
            throw new Exception("unexpected " + got.Name);
        }
    }
}
`;

test("setup: an initialised project with a C# target", async () => {
  assert.equal((await sdkloom("init")).code, 0);
  edit("sdkloom.config.ts", (text) => text.replace('typescript: { package: "petstore-sdk" } }', 'typescript: { package: "petstore-sdk" }, csharp: { package: "Petstore.Sdk" } }'));
});

test("build writes a netstandard2.1 project with the kit, mocks and errors, and locks it", async () => {
  const result = await sdkloom("build");

  assert.equal(result.code, 0, result.err.join("\n"));
  for (const path of ["Petstore.Sdk.csproj", "Client.cs", "Models.cs", "Errors.cs", "Middleware.cs", "Testing.cs", "Runtime/Client.cs"]) {
    assert.ok(existsSync(join(root, "generated", "csharp", path)), path);
  }
  assert.match(readFileSync(join(root, "generated", "csharp", "Middleware.cs"), "utf8"), /public static async Task<HttpResponse> bearer\(HttpRequest req, Next next, Context ctx\)/);
  const lock = JSON.parse(readFileSync(join(root, "sdkloom.lock.json"), "utf8")) as { targets: Record<string, { profile: string }> };
  assert.equal(lock.targets["csharp"]?.profile, "csharp@>=8");
  assert.deepEqual((await sdkloom("build", "--check")).out, ["build is up to date"]);
});

test("test runs every scenario in C# and the author's C# tests, leaving the output directory clean", async () => {
  write("tests/csharp/PetsTests.cs", CSHARP_TEST);
  const result = await sdkloom("test");

  assert.equal(result.code, 0, [...result.out, ...result.err].join("\n"));
  for (const id of ["0001-get-pet", "NewPet", "Pet"]) {
    assert.ok(passedIn(result.out, id, "typescript") && passedIn(result.out, id, "csharp"), result.out.join("\n"));
  }
  assert.ok(result.out.includes("ok PetsTests.GetPetSendsTheApiKey"), result.out.join("\n"));
  assert.deepEqual((await sdkloom("build", "--check")).out, ["build is up to date"]);
});

test("a middleware that differs in C# is reported for C#", async () => {
  write("custom/csharp/Middleware.cs", 'public static Task<HttpResponse> bearer(HttpRequest req, Next next, Context ctx) => next(req.WithHeader("authorization", "Token x"));\n');
  const result = await sdkloom("test");
  rmSync(join(root, "custom"), { recursive: true, force: true });

  assert.equal(result.code, 1);
  assert.ok(passedIn(result.out, "0001-get-pet", "typescript") && failedIn(result.out, "0001-get-pet", "csharp"), result.out.join("\n"));
});

test("publish --dry-run packages a .nupkg with the nuspec, the library and the README", async () => {
  edit("sdkloom.config.ts", (text) => text.replace(/(  targets: .*\n)/, '$1  publish: { license: "MIT", repository: "https://github.com/example/petstore" },\n'));
  const result = await sdkloom("publish", "--dry-run");

  assert.equal(result.code, 0, result.err.join("\n"));
  const nupkg = join(root, "dist", "csharp", "petstore.sdk.0.1.0.nupkg");
  assert.ok(existsSync(nupkg));
  const listing = new TextDecoder().decode(readFileSync(nupkg));
  for (const entry of ["[Content_Types].xml", "_rels/.rels", "Petstore.Sdk.nuspec", "lib/netstandard2.1/Petstore.Sdk.dll", "README.md"]) {
    assert.ok(listing.includes(entry), entry);
  }
  const bom = JSON.parse(readFileSync(join(root, "dist", "csharp", "bom.cdx.json"), "utf8")) as { metadata: { component: { purl: string } } };
  assert.equal(bom.metadata.component.purl, "pkg:nuget/Petstore.Sdk@0.1.0");
  const first = readFileSync(nupkg);
  assert.equal((await sdkloom("publish", "--dry-run")).code, 0);
  assert.deepEqual(readFileSync(nupkg), first, "the same SDK gives the same package bytes");
});

test("publish pushes the package with the NuGet API", async () => {
  edit("sdkloom.config.ts", (text) => text.replace(/, csharp: \{ package: "Petstore.Sdk" \}/, "").replace('typescript: { package: "petstore-sdk" }', 'csharp: { package: "Petstore.Sdk" }'));
  const received: { method: string; url: string; key: string; body: string }[] = [];
  const server = createServer((request, response) => {
    const chunks: Uint8Array[] = [];
    request.on("data", (chunk: Uint8Array) => chunks.push(chunk));
    request.on("end", () => {
      received.push({ method: request.method ?? "", url: request.url ?? "", key: String(request.headers["x-nuget-apikey"]), body: Array.from(concat(chunks), (byte) => String.fromCharCode(byte)).join("") });
      response.writeHead(201);
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const base = `http://127.0.0.1:${typeof address === "object" && address !== null ? address.port : 0}`;
  const saved = { ...env };
  Object.assign(env, { SDKLOOM_ALLOW_INSECURE_REGISTRY: "1", SDKLOOM_NUGET_URL: `${base}/api/v2/package`, NUGET_API_KEY: "nuget-secret" });
  try {
    const result = await sdkloom("publish", "--yes");

    assert.equal(result.code, 0, [...result.out, ...result.err].join("\n"));
    const [push] = received;
    assert.equal(push?.method, "PUT");
    assert.equal(push?.url, "/api/v2/package");
    assert.equal(push?.key, "nuget-secret");
    assert.match(push?.body ?? "", /name="package"; filename="petstore\.sdk\.0\.1\.0\.nupkg"/);
    assert.match(push?.body ?? "", /PK\u0003\u0004/);
  } finally {
    for (const key of Object.keys(env)) if (!(key in saved)) delete env[key];
    Object.assign(env, saved);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
