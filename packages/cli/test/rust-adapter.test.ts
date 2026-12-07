// End to end for the Rust TLS adapters: an author runs `sdkloom adapter rust ureq` and `reqwest` in a fresh project, and
// the SDK's own Client makes calls to a local HTTPS server (fixtures/rust-adapter/https.rs).
//
// It needs a Rust 1.88+ cargo and crates.io (it fetches ureq, reqwest, rustls and rcgen), so it skips cleanly when either
// is missing; every other failure fails the test.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, type SpawnSyncTextResult } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/run.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
const FIXTURE = join(import.meta.dirname, "fixtures", "rust-adapter", "https.rs");
/** rcgen 0.14 needs Rust 1.88; the adapters themselves need 1.85. */
const MIN_MAJOR = 1;
const MIN_MINOR = 88;
const BUILD_TIMEOUT_MS = 900_000;

mkdirSync(join(REPO, ".tmp"), { recursive: true });
const root = mkdtempSync(join(REPO, ".tmp", "rust-adapter-"));
after(() => rmSync(root, { recursive: true, force: true }));

const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "NODE_TEST_CONTEXT" && key !== "RUSTUP_TOOLCHAIN"));

function cargo(args: readonly string[]): SpawnSyncTextResult {
  return spawnSync("cargo", [...args], { cwd: root, env: { ...env, CARGO_TARGET_DIR: join(root, "target") }, encoding: "utf8", timeout: BUILD_TIMEOUT_MS });
}

/** Why this machine cannot run the test, or undefined when it can. */
function missing(): string | undefined {
  const version = cargo(["--version"]);
  if (version.error !== undefined || version.status !== 0) return "cargo is not installed";
  const [major = 0, minor = 0] = (/cargo (\d+)\.(\d+)/.exec(version.stdout) ?? []).slice(1).map(Number);
  if (major < MIN_MAJOR || (major === MIN_MAJOR && minor < MIN_MINOR)) return `cargo ${major}.${minor} is older than ${MIN_MAJOR}.${MIN_MINOR}`;
  return undefined;
}

async function sdkloom(...argv: string[]): Promise<number> {
  return run(argv, { cwd: root, out: () => {}, err: (line) => console.error(line) });
}

const APP_MANIFEST = `[package]
name = "app"
version = "0.0.0"
edition = "2021"
publish = false

[dependencies]
petstore-sdk = { path = "../generated/rust" }
petstore-sdk-ureq = { path = "../adapters/rust-ureq" }
petstore-sdk-reqwest = { path = "../adapters/rust-reqwest" }

[dev-dependencies]
rcgen = "0.14"
rustls = "0.23"
ureq = "3"
reqwest = { version = "0.13", features = ["blocking"] }

[workspace]
`;

test("a fresh Rust SDK calls an https server through each adapter", { timeout: BUILD_TIMEOUT_MS }, async (t) => {
  const reason = missing();
  if (reason !== undefined) return t.skip(reason);

  assert.equal(await sdkloom("init", "--targets", "rust"), 0);
  assert.equal(await sdkloom("build"), 0);
  assert.equal(await sdkloom("adapter", "rust", "ureq"), 0);
  assert.equal(await sdkloom("adapter", "rust", "reqwest"), 0);

  mkdirSync(join(root, "app", "src"), { recursive: true });
  mkdirSync(join(root, "app", "tests"), { recursive: true });
  writeFileSync(join(root, "app", "Cargo.toml"), APP_MANIFEST);
  writeFileSync(join(root, "app", "src", "lib.rs"), "");
  copyFileSync(FIXTURE, join(root, "app", "tests", "https.rs"));

  const manifest = join(root, "app", "Cargo.toml");
  const fetched = cargo(["fetch", "--manifest-path", manifest]);
  if (fetched.status !== 0) return t.skip(`crates.io is not reachable: ${fetched.stderr.trim().split("\n").at(-1) ?? ""}`);

  const tested = cargo(["test", "--manifest-path", manifest, "--color", "never"]);
  const output = `${tested.stdout}${tested.stderr}`;
  assert.equal(tested.status, 0, output);
  assert.match(output, /test ureq_adapter_calls_an_https_server \.\.\. ok/);
  assert.match(output, /test reqwest_adapter_calls_an_https_server \.\.\. ok/);
});
