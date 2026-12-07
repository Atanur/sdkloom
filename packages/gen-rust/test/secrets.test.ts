// A generated Rust model and Options never write a secret with {:?} or {:#?}, and the kit hides credential headers.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SENTINEL, SENTINEL_LIST, SENTINEL_MAP, secretIr } from "../../gen-typescript/test/secret-fixture.ts";
import { generateRust } from "../src/index.ts";

const KIT_DIR = join(import.meta.dirname, "..", "..", "..", "kits", "rust");
const CARGO = process.env["SDKLOOM_CARGO"] ?? join(homedir(), ".cargo", "bin", "cargo");
const TOOLCHAINS = existsSync(CARGO) ? ["1.70", "stable"] : [];
const root = mkdtempSync(join(tmpdir(), "sdkloom-rust-secret-"));
after(() => rmSync(root, { recursive: true, force: true }));

function generate(): ReadonlyMap<string, string> {
  const { ir, middlewareSources } = secretIr();
  const manifest = JSON.parse(readFileSync(join(KIT_DIR, "kit.json"), "utf8")) as { name: string; version: string; supports: string };
  const files = readdirSync(join(KIT_DIR, "src", "runtime"))
    .filter((path) => path.endsWith(".rs"))
    .sort()
    .map((path) => ({ path, text: readFileSync(join(KIT_DIR, "src", "runtime", path), "utf8") }));
  return generateRust({
    ir,
    kit: { name: manifest.name, version: manifest.version, supports: manifest.supports, files },
    crateName: "vaults",
    version: "1.0.0",
    sdkloomVersion: "0.1.0",
    source: "sdk/index.ts",
    middlewareSources,
  }).files;
}

const PROGRAM = `use vaults::mock::mock_client;
use vaults::{Error, Json, Options, Request, Response, Vault};

const SENTINEL: &str = ${JSON.stringify(SENTINEL)};
const SECRETS: [&str; 3] = [SENTINEL, ${JSON.stringify(SENTINEL_LIST)}, ${JSON.stringify(SENTINEL_MAP)}];

fn hides(what: &str, text: String) {
    for secret in SECRETS {
        assert!(!text.contains(secret), "{} leaks: {}", what, text);
    }
    assert!(text.contains("[REDACTED]"), "{} does not say it redacted: {}", what, text);
}

fn main() {
    let vault = Vault {
        label: "main".to_string(),
        token: SENTINEL.to_string(),
        backups: vec![SECRETS[1].to_string()],
        extra: Some(vec![("k".to_string(), SECRETS[2].to_string())].into_iter().collect()),
        extra_fields: Vec::new(),
    };
    hides("model {:?}", format!("{:?}", vault));
    hides("model {:#?}", format!("{:#?}", vault));
    hides("vec of models", format!("{:?}", vec![vault.clone()]));
    assert!(format!("{:?}", vault).contains("main"));
    assert_eq!(vault.token, SENTINEL);
    let unset = Vault { extra: None, ..vault.clone() };
    assert!(format!("{:?}", unset).contains("extra: None"), "{:?}", unset);

    let options = Options { api_key: SENTINEL.to_string(), region: Some("eu".to_string()), ..Options::default() };
    hides("options", format!("{:?}", options));
    assert!(format!("{:?}", options).contains("eu"));

    let (client, mock) = mock_client(options);
    mock.get_vault.returns(vault.clone());
    let got = client.get_vault("1").unwrap();
    assert_eq!(got.token, SENTINEL);
    let call = &mock.get_vault.calls()[0];
    assert_eq!(call.header("authorization").as_deref(), Some(format!("Bearer {}", SENTINEL).as_str()));
    hides("recorded request", format!("{:?}", call.with_header("X-API-KEY", SENTINEL)));
    hides("request {:#?}", format!("{:#?}", call));

    mock.get_vault.fails(500, None);
    let error: Error = client.get_vault("1").unwrap_err();
    let response = Response::new(401, vec![("Set-Cookie".to_string(), format!("sid={}", SENTINEL)), ("Accept".to_string(), "a".to_string())], SENTINEL.as_bytes().to_vec());
    hides("response", format!("{:?}", response));
    assert!(format!("{:?}", response).contains("Accept"));
    let failure = Error::api_error("ApiError", 401, Json::Null, response);
    for text in [format!("{}", error), format!("{:?}", error), format!("{}", failure), format!("{:?}", failure), format!("{:#?}", failure)] {
        assert!(!text.contains(SENTINEL), "{}", text);
    }
    let _ = Request::new("GET", "https://a.test/");
    println!("ok");
}
`;

for (const toolchain of TOOLCHAINS) {
  test(`the generated model, Options, request and error redact secrets (Rust ${toolchain})`, () => {
    const dir = join(root, toolchain);
    const files = generate();
    assert.match(files.get("src/models.rs") ?? "", /impl std::fmt::Debug for Vault \{[\s\S]*f\.field\("token", &Redacted\);[\s\S]*f\.field\("extra", &self\.extra\.as_ref\(\)\.map\(\|_\| Redacted\)\);/);
    assert.match(files.get("src/models.rs") ?? "", /#\[derive\(Clone, PartialEq\)\]\npub struct Vault/);
    assert.match(files.get("src/client.rs") ?? "", /impl std::fmt::Debug for Options/);
    for (const [base, tree] of [
      [join(dir, "sdk"), files],
      [join(dir, "app"), new Map([["Cargo.toml", `[package]\nname = "app"\nversion = "0.0.0"\nedition = "2021"\n\n[dependencies]\nvaults = { path = "../sdk" }\n`], ["src/main.rs", PROGRAM]])],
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
