// End-to-end for the Rust target: an author adds targets.rust, builds, tests (native Rust tests too) and publishes to a
// fake crates.io.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { run } from "../src/run.ts";
import { failedIn, passedIn } from "./matrix.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const root = mkdtempSync(join(REPO, ".tmp", "rust-"));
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

const RUST_TEST = `use petstore_sdk::mock::{examples, mock_client};
use petstore_sdk::Options;

#[test]
fn get_pet_sends_the_api_key() {
    let (client, mock) = mock_client(Options { api_key: "secret".to_string(), ..Options::default() });
    let mut pet = examples::pet();
    pet.name = "Rex".to_string();
    mock.get_pet.returns(pet);

    let got = client.get_pet("p1").unwrap();

    assert_eq!(got.name, "Rex");
    assert_eq!(mock.get_pet.calls()[0].header("authorization").as_deref(), Some("Bearer secret"));
}
`;

test("setup: an initialised project with a Rust target", async () => {
  assert.equal((await sdkloom("init")).code, 0);
  edit("sdkloom.config.ts", (text) => text.replace('typescript: { package: "petstore-sdk" } }', 'typescript: { package: "petstore-sdk" }, rust: { crate: "petstore-sdk" } }'));
});

test("build writes a dependency-free crate with the kit and mocks, and locks it", async () => {
  const result = await sdkloom("build");

  assert.equal(result.code, 0, result.err.join("\n"));
  for (const path of ["Cargo.toml", "src/lib.rs", "src/client.rs", "src/middleware.rs", "src/mock.rs", "src/runtime/client.rs"]) {
    assert.ok(existsSync(join(root, "generated", "rust", path)), path);
  }
  assert.match(readFileSync(join(root, "generated", "rust", "src", "middleware.rs"), "utf8"), /^pub fn bearer\(req: Request, next: Next, ctx: &Context\)/m);
  const lock = JSON.parse(readFileSync(join(root, "sdkloom.lock.json"), "utf8")) as { targets: Record<string, { profile: string }> };
  assert.equal(lock.targets["rust"]?.profile, "rust@>=1.70");
  assert.deepEqual((await sdkloom("build", "--check")).out, ["build is up to date"]);
});

test("test runs every scenario in Rust and the author's Rust tests", async () => {
  write("tests/rust/pets.rs", RUST_TEST);
  const result = await sdkloom("test");

  assert.equal(result.code, 0, [...result.out, ...result.err].join("\n"));
  for (const id of ["0001-get-pet", "NewPet", "Pet"]) {
    assert.ok(passedIn(result.out, id, "typescript") && passedIn(result.out, id, "rust"), result.out.join("\n"));
  }
  assert.ok(result.out.some((line) => /test get_pet_sends_the_api_key \.\.\. ok|test result: ok\. 1 passed/.test(line)), result.out.join("\n"));
});

test("a middleware that differs in Rust is reported for Rust", async () => {
  write("custom/rust/middleware.rs", 'pub fn bearer(req: Request, next: Next, ctx: &Context) -> Result<Response, Error> {\n    next(req.with_header("authorization", "Token x"))\n}\n');
  const result = await sdkloom("test");
  rmSync(join(root, "custom"), { recursive: true, force: true });

  assert.equal(result.code, 1);
  assert.ok(passedIn(result.out, "0001-get-pet", "typescript") && failedIn(result.out, "0001-get-pet", "rust"), result.out.join("\n"));
});

test("publish --dry-run packages a .crate with the registry metadata in Cargo.toml", async () => {
  edit("sdkloom.config.ts", (text) => text.replace(/(  targets: .*\n)/, '$1  publish: { license: "MIT", repository: "https://github.com/example/petstore" },\n'));
  const result = await sdkloom("publish", "--dry-run");

  assert.equal(result.code, 0, result.err.join("\n"));
  const crate = join(root, "dist", "rust", "petstore-sdk-0.1.0.crate");
  assert.ok(existsSync(crate));
  const tar = new TextDecoder().decode(gunzipSync(readFileSync(crate)));
  assert.match(tar, /petstore-sdk-0\.1\.0\/Cargo\.toml/);
  assert.match(tar, /license = "MIT"/);
  assert.match(tar, /repository = "https:\/\/github\.com\/example\/petstore"/);
  const bom = JSON.parse(readFileSync(join(root, "dist", "rust", "bom.cdx.json"), "utf8")) as { metadata: { component: { purl: string } } };
  assert.equal(bom.metadata.component.purl, "pkg:cargo/petstore-sdk@0.1.0");
});

test("publish uploads the crate with the crates.io publish API", async () => {
  edit("sdkloom.config.ts", (text) => text.replace(/, rust: \{ crate: "petstore-sdk" \}/, "").replace('typescript: { package: "petstore-sdk" }', 'rust: { crate: "petstore-sdk" }'));
  const received: { method: string; url: string; auth: string; body: Uint8Array }[] = [];
  const server = createServer((request, response) => {
    const chunks: Uint8Array[] = [];
    request.on("data", (chunk: Uint8Array) => chunks.push(chunk));
    request.on("end", () => {
      received.push({ method: request.method ?? "", url: request.url ?? "", auth: String(request.headers["authorization"]), body: concat(chunks) });
      response.writeHead(200, { "content-type": "application/json" });
      response.end('{"warnings":{"invalid_categories":[],"invalid_badges":[],"other":[]}}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const base = `http://127.0.0.1:${typeof address === "object" && address !== null ? address.port : 0}`;
  const saved = { ...env };
  Object.assign(env, { SDKLOOM_ALLOW_INSECURE_REGISTRY: "1", SDKLOOM_CRATES_URL: base, CARGO_REGISTRY_TOKEN: "crates-secret" });
  try {
    const result = await sdkloom("publish", "--yes");

    assert.equal(result.code, 0, [...result.out, ...result.err].join("\n"));
    const [upload] = received;
    assert.equal(upload?.method, "PUT");
    assert.equal(upload?.url, "/api/v1/crates/new");
    assert.equal(upload?.auth, "crates-secret");
    const body = upload?.body ?? new Uint8Array();
    const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
    const jsonLength = view.getUint32(0, true);
    const metadata = JSON.parse(new TextDecoder().decode(body.subarray(4, 4 + jsonLength))) as { name: string; vers: string; license: string; deps: unknown[]; rust_version: string };
    assert.deepEqual([metadata.name, metadata.vers, metadata.license, metadata.deps, metadata.rust_version], ["petstore-sdk", "0.1.0", "MIT", [], "1.70"]);
    const crateLength = view.getUint32(4 + jsonLength, true);
    assert.equal(body.length, 8 + jsonLength + crateLength);
    assert.deepEqual([...body.subarray(8 + jsonLength, 10 + jsonLength)], [0x1f, 0x8b], "the crate is gzipped");
  } finally {
    for (const key of Object.keys(env)) if (!(key in saved)) delete env[key];
    Object.assign(env, saved);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
