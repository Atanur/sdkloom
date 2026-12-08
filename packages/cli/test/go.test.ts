// End-to-end for the Go target: an author adds targets.go, builds and tests; native Go tests run too.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
// run.ts first: the language modules import each other through it.
import { run } from "../src/run.ts";
import { placeholderVersion } from "../src/languages/go.ts";
import { failedIn, passedIn } from "./matrix.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const root = mkdtempSync(join(REPO, ".tmp", "go-"));
after(() => rmSync(root, { recursive: true, force: true }));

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

function edit(path: string, change: (text: string) => string): () => void {
  const file = join(root, path);
  const original = readFileSync(file, "utf8");
  writeFileSync(file, change(original));
  return () => writeFileSync(file, original);
}

const GO_TEST = `package pets_test

import (
	"context"
	"testing"

	"example.com/petstore"
	"example.com/petstore/petstoremock"
)

func TestGetPetSendsTheAPIKey(t *testing.T) {
	client, mock := petstoremock.New(petstore.Options{APIKey: "secret"})
	pet := petstoremock.Examples.Pet()
	pet.Name = "Rex"
	mock.GetPet.Returns(pet)

	got, err := client.GetPet(context.Background(), "p1")

	if err != nil || got.Name != "Rex" || *mock.GetPet.Calls()[0].Header("authorization") != "Bearer secret" {
		t.Fatalf("%v %v", got, err)
	}
}
`;

test("setup: an initialised project with a Go target", async () => {
  assert.equal((await sdkloom("init")).code, 0);
  edit("sdkloom.config.ts", (text) => text.replace('typescript: { package: "petstore-sdk" } }', 'typescript: { package: "petstore-sdk" }, go: { module: "example.com/petstore" } }'));
});

test("build writes a Go module with the SDK package, the kit and a mock package, and locks it", async () => {
  const result = await sdkloom("build");

  assert.equal(result.code, 0, result.err.join("\n"));
  for (const path of ["go.mod", "client.go", "middleware.go", "petstoremock/mock.go", "internal/sdkruntime/client.go"]) {
    assert.ok(existsSync(join(root, "generated", "go", path)), path);
  }
  assert.match(readFileSync(join(root, "generated", "go", "middleware.go"), "utf8"), /^func bearer\(req sdkruntime\.Request, next sdkruntime\.Next, ctx sdkruntime\.Context\)/m);
  const lock = JSON.parse(readFileSync(join(root, "sdkloom.lock.json"), "utf8")) as { targets: Record<string, { profile: string }> };
  assert.equal(lock.targets["go"]?.profile, "go@>=1.18");
  assert.deepEqual((await sdkloom("build", "--check")).out, ["build is up to date"]);
});

test("test runs every scenario in Go and the author's Go tests", async () => {
  write("tests/go/pets_test.go", GO_TEST);
  const result = await sdkloom("test");

  assert.equal(result.code, 0, [...result.out, ...result.err].join("\n"));
  for (const id of ["0001-get-pet", "NewPet", "Pet"]) {
    assert.ok(passedIn(result.out, id, "typescript") && passedIn(result.out, id, "go"), result.out.join("\n"));
  }
  assert.ok(result.out.some((line) => /^ok\s+sdkloomtests/.test(line)), result.out.join("\n"));
});

test("a middleware that differs in Go is reported for Go", async () => {
  write("custom/go/middleware.go", 'package custom\n\nimport "sdkruntime"\n\nfunc bearer(req sdkruntime.Request, next sdkruntime.Next, ctx sdkruntime.Context) (sdkruntime.Response, error) {\n\treturn next(req.WithHeader("authorization", "Token x"))\n}\n');
  const result = await sdkloom("test");
  rmSync(join(root, "custom"), { recursive: true, force: true });

  assert.equal(result.code, 1);
  assert.ok(passedIn(result.out, "0001-get-pet", "typescript") && failedIn(result.out, "0001-get-pet", "go"), result.out.join("\n"));
});

test("publish packages a Go module zip and explains that Go publishes by tag", async () => {
  const result = await sdkloom("publish", "--dry-run");

  assert.equal(result.code, 0, result.err.join("\n"));
  assert.ok(existsSync(join(root, "dist", "go", "v0.1.0.zip")));
  const bom = JSON.parse(readFileSync(join(root, "dist", "go", "bom.cdx.json"), "utf8")) as { metadata: { component: { purl: string } } };
  assert.equal(bom.metadata.component.purl, "pkg:golang/example.com/petstore@v0.1.0");
});

test("a module path with a major version suffix is required at that major version", () => {
  assert.equal(placeholderVersion("example.com/payments"), "v0.0.0");
  assert.equal(placeholderVersion("github.com/acme/demo/v3"), "v3.0.0");
  assert.equal(placeholderVersion("github.com/acme/demo/v1"), "v0.0.0");
  assert.equal(placeholderVersion("github.com/acme/v2demo"), "v0.0.0");
});
