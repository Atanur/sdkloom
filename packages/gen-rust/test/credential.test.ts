// Credential config fields and per-operation skip: generated only when the IR has them, and the crate compiles and runs.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { extract, get, middleware, model, sdk, t } from "@sdkloom/core";
import { transpileMiddleware } from "@sdkloom/transpile";
import { generateRust } from "../src/index.ts";
import { secretIr } from "../../gen-typescript/test/secret-fixture.ts";

const KIT_DIR = join(import.meta.dirname, "..", "..", "..", "kits", "rust");
const CARGO = process.env["SDKLOOM_CARGO"] ?? join(homedir(), ".cargo", "bin", "cargo");
const TOOLCHAINS = existsSync(CARGO) ? ["stable"] : [];
const root = mkdtempSync(join(tmpdir(), "sdkloom-rust-credential-"));
after(() => rmSync(root, { recursive: true, force: true }));

const oauth = middleware("oauth", { auth: true, config: { token: t.credential({ doc: "Bearer token." }), region: t.optional(t.string()) } }, async (req, next, ctx) =>
  next(req.withHeader("authorization", `Bearer ${ctx.config.token}`)),
);
const Pong = model("Pong", { ok: t.bool() });
const definition = sdk("Pings", {
  servers: { production: "https://pings.example.com" },
  use: [oauth],
  operations: {
    ping: get("/ping", { returns: Pong }),
    health: get("/health", { auth: [], returns: Pong }),
  },
});

function generate(ir = extract(definition).ir, middlewareSources = extract(definition).middlewareSources): ReadonlyMap<string, string> {
  const manifest = JSON.parse(readFileSync(join(KIT_DIR, "kit.json"), "utf8")) as { name: string; version: string; supports: string };
  const files = readdirSync(join(KIT_DIR, "src", "runtime"))
    .filter((path) => path.endsWith(".rs"))
    .sort()
    .map((path) => ({ path, text: readFileSync(join(KIT_DIR, "src", "runtime", path), "utf8") }));
  return generateRust({ ir, kit: { name: manifest.name, version: manifest.version, supports: manifest.supports, files }, crateName: "pings", version: "1.0.0", sdkloomVersion: "0.1.0", source: "sdk/index.ts", middlewareSources }).files;
}

test("a credential field is a Credential option, resolved per request, and a skipping operation names what it skips", () => {
  const files = generate();
  const client = files.get("src/client.rs") ?? "";
  assert.match(client, /pub token: Credential,/);
  assert.match(client, /entry_with_credentials\("oauth", middleware::oauth, vec!\[\("region"\.to_string\(\), options\.region\.to_json\(\)\)\], vec!\[\("token"\.to_string\(\), Some\(options\.token\.clone\(\)\)\)\]\)/);
  assert.match(client, /static SKIP_HEALTH: &\[&str\] = &\["oauth"\];/);
  assert.match(client, /call_skipping\(&self\.runtime, &SPEC_HEALTH, SKIP_HEALTH, args, options\)/);
  assert.match(files.get("src/lib.rs") ?? "", /pub use runtime::Credential;/);
  assert.match(files.get("README.md") ?? "", /`Credential`/);
});

test("an IR without credentials or skip generates no credential or skip code", () => {
  const { ir, middlewareSources } = secretIr();
  const files = generate(ir, middlewareSources);
  for (const path of ["src/client.rs", "src/lib.rs", "src/mock.rs"]) {
    assert.doesNotMatch(files.get(path) ?? "", /Credential|call_skipping|SKIP_/, path);
  }
});

const PROGRAM = `use pings::mock::mock_client;
use pings::{Credential, Options, Pong};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

fn main() {
    let calls = Arc::new(AtomicUsize::new(0));
    let counter = calls.clone();
    let token = Credential::provider(move || Ok(format!("t{}", counter.fetch_add(1, Ordering::SeqCst) + 1)));
    assert!(!format!("{:?}", Options { token: "SECRET_TEXT".into(), ..Options::default() }).contains("SECRET_TEXT"));
    let (client, mock) = mock_client(Options { token, ..Options::default() });
    let pong = Pong { ok: true, extra_fields: Vec::new() };
    mock.ping.returns(pong.clone());
    mock.health.returns(pong);
    client.ping().unwrap();
    client.ping().unwrap();
    client.health().unwrap();
    assert_eq!(mock.ping.calls()[0].header("authorization").as_deref(), Some("Bearer t1"));
    assert_eq!(mock.ping.calls()[1].header("authorization").as_deref(), Some("Bearer t2"));
    assert_eq!(mock.health.calls()[0].header("authorization"), None);
    let (failing, _) = mock_client(Options { token: Credential::provider(|| Err("vault is down".to_string())), ..Options::default() });
    let message = failing.ping().unwrap_err().to_string();
    assert!(message.contains("oauth") && message.contains("token") && message.contains("vault is down"), "{}", message);
    println!("ok");
}
`;

for (const toolchain of TOOLCHAINS) {
  test(`the generated crate resolves credentials and skips middleware (Rust ${toolchain})`, () => {
    const dir = join(root, toolchain);
    for (const [base, tree] of [
      [join(dir, "sdk"), generate()],
      [join(dir, "app"), new Map([["Cargo.toml", `[package]\nname = "app"\nversion = "0.0.0"\nedition = "2021"\n\n[dependencies]\npings = { path = "../sdk" }\n`], ["src/main.rs", PROGRAM]])],
    ] as const) {
      for (const [path, text] of tree) {
        mkdirSync(dirname(join(base, path)), { recursive: true });
        writeFileSync(join(base, path), text);
      }
    }
    const result = spawnSync(CARGO, [`+${toolchain}`, "run", "--offline", "--quiet"], { cwd: join(dir, "app"), encoding: "utf8", env: { ...process.env, RUSTFLAGS: "-D warnings" } });
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    assert.equal(result.stdout.trim(), "ok");
  });
}

test("ctx.state.setIfAbsent and deleteIf transpile to the atomic State methods", () => {
  const lease = middleware("lease", { config: { token: t.credential() } }, async (req, next, ctx) => {
    if (ctx.state.setIfAbsent("lock", "me", { ttlMs: 500 })) {
      ctx.state.deleteIf("lock", "me");
    }
    return next(req);
  });
  const { ir, middlewareSources } = extract(sdk("A", { servers: { p: "https://a.example" }, use: [lease], operations: { x: get("/x") } }));
  const code = transpileMiddleware({ name: "lease", source: middlewareSources.get("lease") ?? "", config: ir.middlewares[0]?.config ?? [] }, "rust", {} as never);
  assert.match(code, /if ctx\.state\.set_if_absent\(&String::from\("lock"\), Json::from\(String::from\("me"\)\), Some\(500_i64\)\) \{/);
  assert.match(code, /ctx\.state\.delete_if\(&String::from\("lock"\), &String::from\("me"\)\);/);
});
