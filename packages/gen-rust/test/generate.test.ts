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
import { typesIr } from "../../gen-typescript/test/types-fixture.ts";
import { emitHarness, generateRust, kitFor, libraryName, type RustInput } from "../src/index.ts";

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

test("docs split on every line terminator, including the Unicode ones a C# comment ends at", () => {
  const base = input();
  const text = "First\nSecond\u2028Third\u0085Fourth\u2029Fifth";
  const ir = {
    ...base.ir,
    doc: text,
    types: base.ir.types.map((named, index) => (index === 0 ? { ...named, doc: text } : named)),
    operations: base.ir.operations.map((operation, index) => (index === 0 ? { ...operation, doc: text } : operation)),
  };
  const files = generateRust({ ...base, ir }).files;

  assert.match(files.get("README.md") ?? "", /First\nSecond\nThird\nFourth\nFifth/);
  assert.match(files.get("src/models.rs") ?? "", /\/\/\/ First\n\/\/\/ Second\n\/\/\/ Third\n\/\/\/ Fourth\n\/\/\/ Fifth/);
  assert.match(files.get("src/lib.rs") ?? "", /\/\/! First\n\/\/! Second\n\/\/! Third\n\/\/! Fourth\n\/\/! Fifth/);
  for (const path of ["README.md", "src/models.rs", "src/client.rs", "src/lib.rs"]) {
    assert.doesNotMatch(files.get(path) ?? "", /[\u0085\u2028\u2029]/, path);
  }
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

    let forward = Json::parse(r#"{"id":"2","amount":"1","currency":"EUR","tags":[],"created-at":"2026-01-01T00:00:00Z","brandNew":1,"method":{"type":"crypto","wallet":"w"}}"#).unwrap();
    mock.transport.route("GET", "/orders/{id}", None).reply_json(200, &forward);
    let got = client.get_order("2", &GetOrderParams::default()).unwrap();
    assert_eq!(got.currency, "EUR");
    assert!(got.extra_fields.iter().any(|(name, _)| name == "brandNew"));
    assert!(matches!(&got.method, PaymentMethod::Unknown { tag, .. } if tag == "crypto"));

    let (client, mock) = mock_client(Options::default());
    mock.get_order.fails(503, None).then().returns(examples::order());
    client.get_order("3", &GetOrderParams::default()).unwrap();
    let names: Vec<String> = mock.events().iter().map(|event| event.name.clone()).collect();
    assert_eq!(names, ["request.start", "retry", "request.retry", "request.end"]);

    // SDKL-OBS-003: on_event, on_events and a tracer
    let first = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let second = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let (one, two) = (first.clone(), second.clone());
    let traceparent = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";
    struct Fixed(&'static str);
    struct FixedSpan(&'static str);
    impl acme_payments::Span for FixedSpan {
        fn traceparent(&self) -> Option<String> {
            Some(self.0.to_string())
        }
        fn end(&self, _: &acme_payments::SpanResult) {}
    }
    impl acme_payments::Tracer for Fixed {
        fn start_span(&self, _: &str, _: &Json) -> Box<dyn acme_payments::Span> {
            Box::new(FixedSpan(self.0))
        }
    }
    let (traced, traced_mock) = mock_client(Options {
        on_event: Some(std::sync::Arc::new(move |name: &str, _: &Json| one.lock().unwrap().push(name.to_string()))),
        on_events: vec![std::sync::Arc::new(move |name: &str, _: &Json| two.lock().unwrap().push(name.to_string()))],
        tracer: Some(std::sync::Arc::new(Fixed(traceparent))),
        ..Options::default()
    });
    traced_mock.get_order.returns(examples::order());
    traced.get_order("5", &GetOrderParams::default()).unwrap();
    assert_eq!(*first.lock().unwrap(), ["request.start", "request.end"]);
    assert_eq!(*second.lock().unwrap(), ["request.start", "request.end"]);
    assert_eq!(traced_mock.get_order.calls()[0].header("traceparent").as_deref(), Some(traceparent));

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
    { id: "get", op: "getOrder", args: { id: "o 1", expand: ["a"] }, config: { apiKey: "k" }, answers: [{ status: 200, json: { id: "o1", amount: "1", currency: "EUR", tags: [], "created-at": "2026-01-01T00:00:00Z", method: { type: "card", last4: "1" } } }] },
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
    const edge = edgeIr();
    // SDKL-HTTP-014: a stream body taken as any reader and a stream result handed over as a BodyStream.
    const stream = { kind: "primitive" as const, name: "stream" as const };
    const mirror = { name: "mirror", method: "POST" as const, path: "/mirror", params: [], body: stream, returns: stream, errors: [], stability: "stable" as const, use: [] };
    const base = { ...edge, operations: [...edge.operations, mirror] };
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
    const client = generateRust({ ...input(), ir, middlewareSources: new Map() }).files.get("src/client.rs") ?? "";
    assert.match(client, /pub fn mirror\(&self, body: impl std::io::Read \+ Send \+ 'static\) -> Result<BodyStream, Error>/);
    assert.match(client, /stream: Some\(StreamBody::new\(body\)\)/);
    const plan = { mode: "scenarios", cases: [{ id: "mirror", op: "mirror", args: { body: "up" }, answers: [{ status: 200, text: "down" }] }] };
    const run = cargo("stable", join(dir, "harness"), ["run"], JSON.stringify(plan));
    assert.equal(run.status, 0, run.output);
    const [mirrored] = JSON.parse(run.stdout) as { outcome: { value?: string }; received: { body: string; headers: Record<string, string> } }[];
    assert.equal(mirrored?.outcome.value, "down");
    assert.equal(mirrored?.received.body, "up");
    assert.equal(mirrored?.received.headers["transfer-encoding"], "chunked");
  });
}

test("the types fixture boxes recursive fields, decodes with the kit's validators and keeps unknown values", () => {
  const files = generateRust({ ...input(), ir: typesIr(), middlewareSources: new Map() }).files;
  const models = files.get("src/models.rs") ?? "";
  // Recursion: a held-in-place cycle is boxed, lists and maps are not.
  assert.match(models, /pub next: Option<std::boxed::Box<Tree>>,/);
  assert.match(models, /pub parent: Option<Option<std::boxed::Box<Tree>>>,/);
  assert.match(models, /pub children: Vec<Tree>,/);
  assert.match(models, /pub left: std::boxed::Box<Expr>,/);
  assert.match(models, /pub folder: Option<Folder>,/);
  // New primitives.
  assert.match(models, /pub on: String,/);
  assert.match(models, /pub data: Json,/);
  assert.match(models, /pub blob: Vec<u8>,/);
  assert.match(models, /"on", path, as_date/);
  assert.match(models, /"id", path, as_uuid/);
  assert.match(models, /"at", path, as_datetime/);
  assert.match(models, /"blob", path, as_bytes/);
  assert.match(models, /"data", path, as_unknown_not_null/);
  // oneOf: Unknown variant, object variants told apart by required fields.
  assert.match(models, /Unknown\(Json\),/);
  assert.match(models, /has_fields\(value, &\["field", "equals"\]\)/);
  assert.match(models, /has_fields\(value, &\["op", "clauses"\]\)/);
  assert.match(models, /Principal::Unknown\(raw\) => raw.clone\(\)/);
  assert.doesNotMatch(models, /one_of_mismatch\(path, &\["string", "object"\], value\)\),\n\s*_ =>\s*Err/);
  // oneOf as body and result.
  const client = files.get("src/client.rs") ?? "";
  assert.match(client, /pub fn search\(&self, body: &Clause\)/);
  assert.match(client, /pub fn search_many\(&self, body: &Vec<Clause>\)/);
  assert.match(client, /Result<Principal, Error>/);
});

test("a oneOf variant called Unknown is refused", () => {
  const ir = typesIr();
  const bad = { ...ir, types: [...ir.types, { name: "Unknown", type: { kind: "object" as const, fields: [{ name: "a", type: { kind: "primitive" as const, name: "string" as const }, optional: false, nullable: false }] } }, { name: "Odd", type: { kind: "oneOf" as const, variants: [{ kind: "ref" as const, name: "Unknown" }, { kind: "primitive" as const, name: "string" as const }] } }] };
  assert.throws(() => generateRust({ ...input(), ir: bad, middlewareSources: new Map() }), /Unknown/);
});

if (TOOLCHAINS.length > 0) {
  test("the types fixture compiles without warnings and round-trips through the harness", () => {
    const ir = typesIr();
    const dir = join(root, "types");
    write(join(dir, "sdk"), generateRust({ ...input(), ir, middlewareSources: new Map() }).files);
    write(join(dir, "harness"), new Map([
      ["Cargo.toml", '[package]\nname = "harness"\nversion = "0.0.0"\nedition = "2021"\n\n[dependencies]\nacme-payments = { path = "../sdk" }\n'],
      ["src/main.rs", emitHarness(ir, "acme_payments")],
    ]));
    const tree = { label: "root", children: [{ label: "a", children: [], parent: null, next: { label: "n", children: [] } }], parent: null, next: { label: "b", children: [], next: { label: "c", children: [] } } };
    const sample = { on: "2024-02-29", at: "2026-01-01T00:00:00.5+01:00", id: "AAAAAAAA-0000-4000-8000-00000000000a", data: { k: [1, null] }, maybe: null, items: [null, 1, "x"], extra: { a: { z: 1 } }, blob: "AQID", blobs: ["", "YQ=="], due: "2026-12-31", owner: null, history: [] };
    const cases = [
      { id: "tree", type: "Tree", value: tree },
      { id: "folder", type: "Folder", value: { name: "f", files: [{ name: "x", folder: { name: "g", files: [] } }] } },
      { id: "expr", type: "Expr", value: { op: "sum", left: { op: "lit", value: 1 }, right: { op: "sum", left: { op: "lit", value: 2 }, right: { op: "lit", value: 3 } } } },
      { id: "sample", type: "Sample", value: sample },
      { id: "unpadded", type: "Sample", value: { ...sample, blob: "YQ" } },
      { id: "condition", type: "Clause", value: { field: "a", equals: "b" } },
      { id: "group", type: "Clause", value: { op: "and", clauses: [{ field: "a", equals: "b" }] } },
      { id: "unknown-object", type: "Clause", value: { other: 1 } },
      { id: "unknown-kind", type: "Clause", value: 5 },
      { id: "principal-string", type: "Principal", value: "root" },
      { id: "principal-user", type: "Principal", value: { id: "00000000-0000-4000-8000-000000000000", email: "e" } },
      { id: "principal-unknown", type: "Principal", value: [1, { a: null }] },
      { id: "bad-date", type: "Sample", value: { ...sample, on: "2023-02-29" } },
      { id: "bad-time", type: "Sample", value: { ...sample, at: "2026-01-01T24:00:00Z" } },
      { id: "bad-uuid", type: "Sample", value: { ...sample, id: "not-a-uuid" } },
      { id: "bad-base64", type: "Sample", value: { ...sample, blob: "a-b_" } },
      { id: "bad-base64-length", type: "Sample", value: { ...sample, blob: "YQQQQ" } },
      { id: "null-unknown", type: "Sample", value: { ...sample, data: null } },
      { id: "null-principal", type: "Principal", value: null },
    ];
    const run = cargo("1.70", join(dir, "harness"), ["run"], JSON.stringify({ mode: "roundtrip", cases }));
    assert.equal(run.status, 0, run.output);
    const outcomes = new Map((JSON.parse(run.stdout) as { id: string; outcome: { ok: boolean; value?: unknown; message?: string } }[]).map((entry) => [entry.id, entry.outcome]));
    const same = (id: string, expected: unknown): void => {
      const outcome = outcomes.get(id);
      assert.equal(outcome?.ok, true, `${id}: ${outcome?.message ?? ""}`);
      assert.deepEqual(outcome?.value, expected, id);
    };
    ["tree", "folder", "expr", "sample", "condition", "group", "unknown-object", "unknown-kind", "principal-string", "principal-user", "principal-unknown"].forEach((id) => same(id, cases.find((entry) => entry.id === id)?.value));
    same("unpadded", { ...sample, blob: "YQ==" });
    for (const id of ["bad-date", "bad-time", "bad-uuid", "bad-base64", "bad-base64-length", "null-unknown", "null-principal"]) assert.equal(outcomes.get(id)?.ok, false, id);
    assert.match(outcomes.get("bad-date")?.message ?? "", /\$\.on: expected an RFC 3339 date, got string "2023-02-29"/);
    assert.match(outcomes.get("bad-base64")?.message ?? "", /\$\.blob: expected base64 bytes/);
  });
}

test("without async the crate has no async client and its runtime module list is the original", () => {
  const files = generateRust(input()).files;

  assert.ok(!files.has("src/async_client.rs"));
  assert.ok(!files.has("src/runtime/aio.rs"));
  assert.doesNotMatch(files.get("src/runtime/mod.rs") ?? "", /aio|opt-in/);
  assert.doesNotMatch(files.get("src/lib.rs") ?? "", /async_client|AsyncClient/);
  assert.doesNotMatch(files.get("src/mock.rs") ?? "", /async_mock_client/);
  assert.deepEqual(kitFor(input().kit, false).files.map((file) => file.path), input().kit.files.map((file) => file.path).filter((path) => path !== "aio.rs"));
});

test("async: true adds the async client, its runtime blocks and an async mock, and says it uses threads", () => {
  const files = generateRust({ ...input(), async: true }).files;
  const client = files.get("src/async_client.rs") ?? "";

  assert.match(files.get("src/runtime/mod.rs") ?? "", /pub mod aio;/);
  assert.match(files.get("src/lib.rs") ?? "", /pub use async_client::AsyncClient;/);
  assert.match(files.get("src/mock.rs") ?? "", /pub fn async_mock_client\(/);
  assert.match(client, /pub fn get_order\(&self, id: &str, params: &GetOrderParams\) -> Blocking<Result<Order, Error>>/);
  assert.match(client, /bounded pool shared by every `AsyncClient` \(8 threads/);
  assert.match(client, /pub fn get_order_with\(&self, id: &str, params: &GetOrderParams, options: &CallOptions\) -> Blocking<Result<Order, Error>>/);
  assert.match(client, /use crate::runtime::\{AsyncStream, Blocking, BodyStream, CallOptions,/);
  assert.match(files.get("Cargo.toml") ?? "", /\[dependencies\]\n$/);
  assert.deepEqual([...generateRust({ ...input(), async: true }).files], [...generateRust({ ...input(), async: true }).files]);
});

test("the manifest lists its features, and the async client is the one the async feature switches", () => {
  const sync = generateRust(input()).files;
  const asynchronous = generateRust({ ...input(), async: true }).files;

  assert.match(sync.get("Cargo.toml") ?? "", /\[features\]\ndefault = \[\]\n\n\[dependencies\]/);
  assert.match(asynchronous.get("Cargo.toml") ?? "", /\[features\]\ndefault = \["async"\]\nasync = \[\]\n\n\[dependencies\]/);
  assert.match(asynchronous.get("src/lib.rs") ?? "", /#\[cfg\(feature = "async"\)\]\npub mod async_client;/);
  assert.match(asynchronous.get("src/lib.rs") ?? "", /#\[cfg\(feature = "async"\)\]\npub use async_client::AsyncClient;/);
  assert.match(asynchronous.get("src/mock.rs") ?? "", /#\[cfg\(feature = "async"\)\]\npub fn async_mock_client\(/);
});

test("the runtime module is private to the crate; its public types are re-exported and oneOf enums can grow", () => {
  const files = generateRust(input()).files;
  const lib = files.get("src/lib.rs") ?? "";

  assert.match(lib, /pub\(crate\) mod runtime;/);
  assert.doesNotMatch(lib, /pub mod runtime;/);
  assert.match(lib, /pub use runtime::\{ApiError, CallOptions,[^}]*RetryPolicy[^}]*SendOptions[^}]*Transport\};\npub use runtime::BodyStream;/);
  assert.match(lib, /#\[doc\(hidden\)\]\npub mod support \{\n\s+pub use crate::runtime::models::\*;\n\s+pub use crate::runtime::\{Clock, DecodeError\};/);
  assert.match(files.get("src/models.rs") ?? "", /#\[derive\(Clone, Debug, PartialEq\)\]\n#\[non_exhaustive\]\npub enum PaymentMethod /);
});

const ASYNC_PROGRAM = `use acme_payments::mock::{async_mock_client, examples};
use acme_payments::{GetOrderParams, Options};
use std::future::Future;
use std::pin::pin;
use std::sync::Arc;
use std::task::{Context, Poll, Wake, Waker};

struct Unpark(std::thread::Thread);
impl Wake for Unpark {
    fn wake(self: Arc<Self>) {
        self.0.unpark();
    }
}

fn block_on<F: Future>(future: F) -> F::Output {
    let waker = Waker::from(Arc::new(Unpark(std::thread::current())));
    let mut context = Context::from_waker(&waker);
    let mut future = pin!(future);
    loop {
        if let Poll::Ready(value) = future.as_mut().poll(&mut context) {
            return value;
        }
        std::thread::park();
    }
}

fn main() {
    let (client, mock) = async_mock_client(Options::default());
    let mut order = examples::order();
    order.id = "o1".to_string();
    mock.get_order.returns(order);
    let got = block_on(client.get_order("o1", &GetOrderParams::default())).unwrap();
    assert_eq!(got.id, "o1");
    assert_eq!(mock.get_order.calls().len(), 1);
    println!("ok");
}
`;

for (const toolchain of TOOLCHAINS) {
  test(`the async client compiles without warnings and answers from the async mock (Rust ${toolchain})`, () => {
    const dir = join(root, `async-${toolchain}`);
    write(join(dir, "sdk"), generateRust({ ...input(), async: true }).files);
    write(join(dir, "app"), new Map([
      ["Cargo.toml", '[package]\nname = "app"\nversion = "0.0.0"\nedition = "2021"\n\n[dependencies]\nacme-payments = { path = "../sdk" }\n'],
      ["src/main.rs", ASYNC_PROGRAM],
    ]));

    const run = cargo(toolchain, join(dir, "app"), ["run"]);

    assert.equal(run.status, 0, run.output);
    assert.equal(run.stdout.trim(), "ok");
  });
}

if (TOOLCHAINS.length > 0) {
  test("the edge fixture's async client (pagination, wait, events) and async harness compile without warnings", () => {
    const edge = edgeIr();
    const stream = { kind: "primitive" as const, name: "stream" as const };
    const ir = { ...edge, operations: [...edge.operations, { name: "mirror", method: "POST" as const, path: "/mirror", params: [], body: stream, returns: stream, errors: [], stability: "stable" as const, use: [] }] };
    const dir = join(root, "edge-async");
    write(join(dir, "sdk"), generateRust({ ...input(), ir, middlewareSources: new Map(), async: true }).files);
    write(join(dir, "harness"), new Map([
      ["Cargo.toml", '[package]\nname = "harness"\nversion = "0.0.0"\nedition = "2021"\n\n[dependencies]\nacme-payments = { path = "../sdk" }\n'],
      ["src/main.rs", emitHarness(ir, "acme_payments", { async: true })],
    ]));
    const built = cargo("1.70", join(dir, "harness"), ["build"]);
    assert.equal(built.status, 0, built.output);
  });
}

test("every operation also has a _with variant taking CallOptions, and the client options include retry and max_redirects", () => {
  const client = generateRust(input()).files.get("src/client.rs") ?? "";

  assert.match(client, /pub fn get_order_with\(&self, id: &str, params: &GetOrderParams, options: &CallOptions\) -> Result<Order, Error> \{\n\s+self\.raw\(\)\.get_order\(options, id, params\)\.map\(\|result\| result\.data\)/);
  assert.match(client, /pub fn get_order\(&self, id: &str, params: &GetOrderParams\) -> Result<Order, Error> \{/);
  assert.match(client, /pub retry: Option<RetryPolicy>,/);
  assert.match(client, /pub max_redirects: Option<u32>,/);
  assert.match(client, /retry: options\.retry\.clone\(\)\.unwrap_or_default\(\),\n\s+max_redirects: options\.max_redirects\.unwrap_or\(DEFAULT_MAX_REDIRECTS\),/);
  assert.match(client, /Arc::new\(StdTransport::with_proxy\(options\.proxy\.clone\(\)\)\)/);
});

test("the harness maps retry, maxRedirects and timeoutMs from the plan's config and serves delayMs, chunked and truncate", () => {
  const harness = emitHarness(input().ir, "acme_payments");

  assert.match(harness, /config\.get\("retry"\)/);
  assert.match(harness, /config\.get\("maxRedirects"\)/);
  assert.match(harness, /config\.get\("timeoutMs"\)\.and_then\(Json::as_i64\)\.unwrap_or\(5000\)/);
  assert.match(harness, /respond\.get\("delayMs"\)/);
  assert.match(harness, /flag\("chunked"\)/);
  assert.match(harness, /payload\.len\(\) \+ 16/);
  assert.match(harness, /connection: close/);
});
