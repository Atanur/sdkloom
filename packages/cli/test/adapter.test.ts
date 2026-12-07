// sdkloom adapter rust <ureq|reqwest>: what the command writes and when it refuses. Node.js only; the generated crates
// are built and called over https in rust-adapter.test.ts.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/run.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const root = mkdtempSync(join(REPO, ".tmp", "adapter-"));
after(() => rmSync(root, { recursive: true, force: true }));

/** A project directory with a sdkloom.config.ts; the config is plain data, so nothing here needs to resolve @sdkloom/core. */
function project(name: string, targets: string): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "sdkloom.config.ts"), `export default { name: "shop", version: "0.1.0", source: "sdk/index.ts", targets: ${targets} };\n`);
  return dir;
}

async function sdkloom(cwd: string, ...argv: string[]): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, { cwd, out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

test("help lists the adapter command", async () => {
  const { code, out } = await sdkloom(root, "help");
  assert.equal(code, 0);
  assert.match(out, /adapter rust \[ureq\|reqwest\]/);
});

test("without a language, or with one that has no adapters, it is a usage error", async () => {
  const none = await sdkloom(root, "adapter");
  assert.equal(none.code, 2);
  assert.match(none.err, /name a language; available: rust/);
  const go = await sdkloom(root, "adapter", "go");
  assert.equal(go.code, 2);
  assert.match(go.err, /no adapters for go/);
});

test("adapter rust without a name lists the adapters and writes nothing", async () => {
  const dir = project("listing", `{ rust: { crate: "shop-sdk" } }`);
  const { code, out } = await sdkloom(dir, "adapter", "rust");
  assert.equal(code, 0);
  assert.match(out, /ureq .*ureq 3/);
  assert.match(out, /reqwest .*reqwest 0\.13/);
  assert.equal(existsSync(join(dir, "adapters")), false);
});

test("an unknown adapter is refused and names the choices", async () => {
  const dir = project("unknown", `{ rust: { crate: "shop-sdk" } }`);
  const { code, err } = await sdkloom(dir, "adapter", "rust", "hyper");
  assert.equal(code, 1);
  assert.match(err, /unknown Rust adapter hyper; available: ureq, reqwest/);
});

test("it needs a project with a rust target", async () => {
  const empty = join(root, "empty");
  mkdirSync(empty, { recursive: true });
  const missing = await sdkloom(empty, "adapter", "rust", "ureq");
  assert.equal(missing.code, 1);
  assert.match(missing.err, /sdkloom\.config\.ts not found/);

  const other = project("python-only", `{ python: { package: "shop" } }`);
  const noRust = await sdkloom(other, "adapter", "rust", "ureq");
  assert.equal(noRust.code, 1);
  assert.match(noRust.err, /no rust target/);
  assert.equal(existsSync(join(other, "adapters")), false);
});

test("ureq: writes a crate that depends on the generated crate and ureq, and says how to use it", async () => {
  const dir = project("ureq", `{ rust: { crate: "shop-sdk" } }`);
  const { code, out } = await sdkloom(dir, "adapter", "rust", "ureq");
  assert.equal(code, 0);

  const manifest = readFileSync(join(dir, "adapters", "rust-ureq", "Cargo.toml"), "utf8");
  assert.match(manifest, /^name = "shop-sdk-ureq"$/m);
  assert.match(manifest, /^shop-sdk = \{ path = "..\/..\/generated\/rust" \}$/m);
  assert.match(manifest, /^ureq = "3"$/m);
  assert.match(manifest, /^rust-version = "1\.85"$/m);

  const lib = readFileSync(join(dir, "adapters", "rust-ureq", "src", "lib.rs"), "utf8");
  assert.doesNotMatch(lib, /\{\{/);
  assert.match(lib, /use shop_sdk::runtime::\{BodyStream, SendOptions\};/);
  assert.match(lib, /use shop_sdk_ureq::UreqTransport;/);
  assert.match(lib, /impl Transport for UreqTransport/);

  assert.match(out, /added adapters\/rust-ureq\//);
  assert.match(out, /use shop_sdk_ureq::UreqTransport;/);
  assert.match(out, /transport: Some\(Arc::new\(UreqTransport::new\(\)\)\)/);
  assert.match(out, /Rust 1\.85 or later/);
});

test("reqwest: the same, with the blocking client", async () => {
  const dir = project("reqwest", `{ rust: { crate: "shop_sdk" } }`);
  const { code, out } = await sdkloom(dir, "adapter", "rust", "reqwest");
  assert.equal(code, 0);
  const manifest = readFileSync(join(dir, "adapters", "rust-reqwest", "Cargo.toml"), "utf8");
  assert.match(manifest, /^name = "shop_sdk-reqwest"$/m);
  assert.match(manifest, /^reqwest = \{ version = "0\.13", features = \["blocking"\] \}$/m);
  const lib = readFileSync(join(dir, "adapters", "rust-reqwest", "src", "lib.rs"), "utf8");
  assert.doesNotMatch(lib, /\{\{/);
  assert.match(lib, /use shop_sdk_reqwest::ReqwestTransport;/);
  assert.match(out, /transport: Some\(Arc::new\(ReqwestTransport::new\(\)\?\)\)/);
});

test("the path to the generated crate follows the target's outDir", async () => {
  const dir = project("outdir", `{ rust: { crate: "shop-sdk", outDir: "build/shop/rust" } }`);
  const { code } = await sdkloom(dir, "adapter", "rust", "ureq");
  assert.equal(code, 0);
  assert.match(readFileSync(join(dir, "adapters", "rust-ureq", "Cargo.toml"), "utf8"), /^shop-sdk = \{ path = "..\/..\/build\/shop\/rust" \}$/m);
});

test("it never overwrites what is there: an adapter the author has edited stays as it is", async () => {
  const dir = project("again", `{ rust: { crate: "shop-sdk" } }`);
  assert.equal((await sdkloom(dir, "adapter", "rust", "ureq")).code, 0);
  const lib = join(dir, "adapters", "rust-ureq", "src", "lib.rs");
  writeFileSync(lib, "// mine\n");
  const second = await sdkloom(dir, "adapter", "rust", "ureq");
  assert.equal(second.code, 1);
  assert.match(second.err, /adapters\/rust-ureq already exists; not overwriting it/);
  assert.equal(readFileSync(lib, "utf8"), "// mine\n");
  assert.equal((await sdkloom(dir, "adapter", "rust", "reqwest")).code, 0);
});
