// The generated Rust SDK compiles with the oldest and newest Rust and behaves against its own mocks and the harness.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { extract } from "@sdkloom/core";
import { edgeIr } from "../../gen-typescript/test/edge-fixture.ts";
import { definition } from "../../gen-typescript/test/fixture.ts";
import { emitHarness, generateRust, libraryName, type RustInput } from "../src/index.ts";

const KIT_DIR = join(import.meta.dirname, "..", "..", "..", "kits", "rust");

function input(middleware?: string): RustInput {
  const { ir, middlewareSources } = extract(definition);
  const manifest = JSON.parse(readFileSync(join(KIT_DIR, "kit.json"), "utf8")) as { name: string; version: string; supports: string };
  const files = readdirSync(join(KIT_DIR, "src", "runtime"))
    .filter((path) => path.endsWith(".rs"))
    .sort()
    .map((path) => ({ path, text: readFileSync(join(KIT_DIR, "src", "runtime", path), "utf8") }));
  return {
    ir,
    kit: { name: manifest.name, version: manifest.version, supports: manifest.supports, files },
    crateName: "acme-payments",
    version: "1.2.3",
    sdkloomVersion: "0.1.0",
    source: "sdk/index.ts",
    middlewareSources,
    ...(middleware === undefined ? {} : { middleware }),
  };
}

const CARGO = process.env["SDKLOOM_CARGO"] ?? join(homedir(), ".cargo", "bin", "cargo");
const TOOLCHAINS = existsSync(CARGO) ? ["1.70", "stable"] : [];
const root = mkdtempSync(join(tmpdir(), "sdkloom-rust-"));
after(() => rmSync(root, { recursive: true, force: true }));

function write(dir: string, files: ReadonlyMap<string, string>): void {
  for (const [path, text] of files) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

function cargo(toolchain: string, dir: string, args: readonly string[], stdin?: string): { status: number | null; stdout: string; output: string } {
  const result = spawnSync(CARGO, [`+${toolchain}`, ...args, "--offline", "--quiet"], { cwd: dir, encoding: "utf8", input: stdin ?? "", env: { ...process.env, RUSTFLAGS: "-D warnings" } });
  return { status: result.status, stdout: result.stdout, output: `${result.stdout}${result.stderr}` };
}

test("generates the crate, the vendored kit, mocks and a manifest without dependencies", () => {
  const files = generateRust(input()).files;

  for (const path of ["Cargo.toml", "src/lib.rs", "src/client.rs", "src/models.rs", "src/middleware.rs", "src/mock.rs", "src/runtime/http.rs", "README.md"]) {
    assert.ok(files.has(path), path);
  }
  assert.match(files.get("Cargo.toml") ?? "", /^rust-version = "1\.70"$/m);
  assert.match(files.get("Cargo.toml") ?? "", /\[dependencies\]\n$/);
  assert.deepEqual([...generateRust(input()).files], [...generateRust(input()).files], "generation is deterministic");
});

test("crate names are checked and become library names", () => {
  assert.equal(libraryName("acme-payments"), "acme_payments");
  assert.throws(() => generateRust({ ...input(), crateName: "Not A Crate" }), /invalid crate name/);
});

test("native middleware in custom/rust/middleware.rs replaces the transpiled one", () => {
  const custom = 'pub fn bearer(req: Request, next: Next, ctx: &Context) -> Result<Response, Error> {\n    next(req.with_header("authorization", "Token x"))\n}\n';
  const text = generateRust(input(custom)).files.get("src/middleware.rs") ?? "";

  assert.equal(text.match(/^pub fn bearer\(/gm)?.length, 1);
  assert.match(text, /Copied from custom\/rust\/middleware\.rs/);
});

const PROGRAM = `use acme_payments::mock::{examples, mock_client};
use acme_payments::{errors, Decimal, GetOrderParams, Json, NewOrder, Options, PaymentMethod};

#[allow(deprecated)]
fn main() {
    let (client, mock) = mock_client(Options::default());
    let mut order = examples::order();
    order.id = "o1".to_string();
    mock.get_order.returns(order);
    let got = client.get_order("o 1", &GetOrderParams { expand: Some(vec!["a".to_string()]) }).unwrap();
    assert_eq!(got.id, "o1");
    let call = &mock.get_order.calls()[0];
    assert!(call.url.ends_with("/orders/o%201?expand=a"), "{}", call.url);
    assert_eq!(call.header("authorization").as_deref(), Some("Bearer test"));

    let forward = Json::parse(r#"{"id":"2","amount":"1","currency":"EUR","tags":[],"created-at":"x","brandNew":1,"method":{"type":"crypto","wallet":"w"}}"#).unwrap();
    mock.transport.route("GET", "/orders/{id}", None).reply_json(200, &forward);
    let got = client.get_order("2", &GetOrderParams::default()).unwrap();
    assert_eq!(got.currency, "EUR");
    assert!(got.extra_fields.iter().any(|(name, _)| name == "brandNew"));
    assert!(matches!(&got.method, PaymentMethod::Unknown { tag, .. } if tag == "crypto"));

    let (client, mock) = mock_client(Options::default());
    mock.get_order.fails(503, None).then().returns(examples::order());
    client.get_order("3", &GetOrderParams::default()).unwrap();
    assert_eq!(mock.events().len(), 1);
    assert_eq!(mock.events()[0].name, "retry");

    mock.create_order.fails(422, Some(Json::parse(r#"{"message":"bad"}"#).unwrap()));
    let error = client.create_order(&NewOrder { amount: Decimal::new("1.00"), ..examples::new_order() }).unwrap_err();
    assert!(error.is(errors::INVALID));
    assert_eq!(error.api().map(|api| api.status), Some(422));

    mock.download_receipt.returns_bytes(vec![1, 2]);
    assert_eq!(client.download_receipt("1").unwrap(), vec![1, 2]);
    mock.count_orders.returns(3);
    assert_eq!(client.count_orders().unwrap(), 3);
    mock.delete_order.returns_nothing();
    client.delete_order("1").unwrap();
    println!("ok");
}
`;

const PLAN = {
  mode: "scenarios",
  cases: [
    { id: "get", op: "getOrder", args: { id: "o 1", expand: ["a"] }, config: { apiKey: "k" }, answers: [{ status: 200, json: { id: "o1", amount: "1", currency: "EUR", tags: [], "created-at": "x", method: { type: "card", last4: "1" } } }] },
    { id: "invalid", op: "createOrder", args: { body: { amount: "1", currency: "TRY" } }, answers: [{ status: 422, json: { message: "bad" } }] },
  ],
};

for (const toolchain of TOOLCHAINS) {
  test(`the generated SDK compiles without warnings and works against its mocks and the harness (Rust ${toolchain})`, () => {
    const dir = join(root, toolchain);
    write(join(dir, "sdk"), generateRust(input()).files);
    const app = (name: string, main: string): Map<string, string> =>
      new Map([
        ["Cargo.toml", `[package]\nname = "${name}"\nversion = "0.0.0"\nedition = "2021"\n\n[dependencies]\nacme-payments = { path = "../sdk" }\n`],
        ["src/main.rs", main],
      ]);
    write(join(dir, "app"), app("app", PROGRAM));
    write(join(dir, "harness"), app("harness", emitHarness(input().ir, "acme_payments")));

    const run = cargo(toolchain, join(dir, "app"), ["run"]);
    assert.equal(run.status, 0, run.output);
    assert.equal(run.stdout.trim(), "ok");

    const harness = cargo(toolchain, join(dir, "harness"), ["run"], JSON.stringify(PLAN));
    assert.equal(harness.status, 0, harness.output);
    const [get, invalid] = JSON.parse(harness.stdout) as { outcome: { ok: boolean; error?: string; value?: { id: string } }; received: { url: string; headers: Record<string, string> } }[];
    assert.equal(get?.outcome.value?.id, "o1");
    assert.equal(get?.received.url, "/orders/o%201?expand=a");
    assert.equal(get?.received.headers["authorization"], "Bearer k");
    assert.equal(invalid?.outcome.error, "Invalid");
  });
}

if (TOOLCHAINS.length > 0) {
  test("the edge fixture generates code and a harness that compile without warnings", () => {
    const base = edgeIr();
    // Mutual recursion (A.b is boxed, so is its example) and text Rust cannot write as JSON writes it.
    const ir = {
      ...base,
      doc: "Back\\u1234slash, bell\b, feed\f, \"quoted\"",
      types: [
        ...base.types,
        { name: "A", doc: "tab\there", type: { kind: "object" as const, fields: [{ name: "b", type: { kind: "ref" as const, name: "B" }, optional: false, nullable: false }] } },
        { name: "B", type: { kind: "object" as const, fields: [{ name: "a", type: { kind: "ref" as const, name: "A" }, optional: false, nullable: true }] } },
      ],
    };
    const dir = join(root, "edge");
    write(join(dir, "sdk"), generateRust({ ...input(), ir, middlewareSources: new Map() }).files);
    write(join(dir, "harness"), new Map([
      ["Cargo.toml", '[package]\nname = "harness"\nversion = "0.0.0"\nedition = "2021"\n\n[dependencies]\nacme-payments = { path = "../sdk" }\n'],
      ["src/main.rs", emitHarness(ir, "acme_payments")],
    ]));
    const built = cargo("stable", join(dir, "harness"), ["build"]);
    assert.equal(built.status, 0, built.output);
  });
}
