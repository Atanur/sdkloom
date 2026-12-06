// The heuristic public-surface extractors behind `sdkloom compare`, one small snippet per language, plus name matching.
// Imported by: node --test (npm test). Sources are synthetic strings; nothing is read from disk.

import { test } from "node:test";
import assert from "node:assert/strict";
import { compareSurfaces } from "../src/surface/compare.ts";
import { extractSurface } from "../src/surface/extract.ts";
import { normalizeName, similarity } from "../src/surface/names.ts";
import type { Method } from "../src/surface/types.ts";

/** "Owner.name/params", sorted, so a test reads like the expected list. */
function signatures(methods: readonly Method[]): string[] {
  return methods.map((method) => `${method.owner === "" ? "" : `${method.owner}.`}${method.name}/${method.params}`).sort();
}

test("normalizeName makes getPayment, get_payment, GetPayment and GetPaymentAsync equal", () => {
  for (const name of ["getPayment", "get_payment", "GetPayment", "GetPaymentAsync", "get_payment_async", "GET_PAYMENT"]) {
    assert.equal(normalizeName(name), "getpayment", name);
  }
  assert.equal(normalizeName("HTTPClient"), "httpclient");
  assert.equal(normalizeName("Async"), "async");
  assert.ok(normalizeName("getPayments") !== normalizeName("getPayment"));
});

test("similarity ranks close names high and unrelated names low", () => {
  assert.ok(similarity("createPayments", "createPayment") > 0.85);
  assert.ok(similarity("listPaymentEvents", "listEvents") >= 0.7);
  assert.ok(similarity("deletePayment", "refund") < 0.5);
});

const TYPESCRIPT = `
export class Client {
  constructor(private key: string) {}
  async getPayment(id: string, opts?: Opts): Promise<Payment> { return this.x({ a: 1 }); }
  static create(key: string): Client { return new Client(key); }
  private secret(): void {}
  protected guard(): void {}
  #hidden(): void {}
  _internal(): void {}
  get name(): string { return ""; }
  listPayments = () => 1;
}
class Hidden { visible(): void {} }
export abstract class Base { abstract run(a: number): void; }
export function helper(a: { x: number; y: number }, b = [1, 2]): string { return ""; }
export const arrow = async (a: number) => a;
function internalFn(): void {}
export interface Api { fetch(id: string): Promise<void>; readonly x: number; }
export type Foo = { m(): void };
// export class Commented { nope() {} }
const s = "export class Fake { nope() {} }";
export { Hidden };
`;

test("TypeScript: exported classes' public methods, exported functions and interface methods", () => {
  const found = signatures(extractSurface("typescript", [{ path: "a.ts", text: TYPESCRIPT }]));

  assert.deepEqual(found, ["Api.fetch/1", "Base.run/1", "Client.create/1", "Client.getPayment/2", "Hidden.visible/0", "arrow/1", "helper/2"]);
});

test("TypeScript: members of a class without semicolons are still found", () => {
  const text = "export class A {\n  x = 1\n  y: string\n  foo(a: number) { return a }\n  bar() {}\n}\n";

  assert.deepEqual(signatures(extractSurface("typescript", [{ path: "a.ts", text }])), ["A.bar/0", "A.foo/1"]);
});

const PYTHON = `"""Module doc: def fake(): pass"""
class Client:
    """Doc

    def not_real(self): pass
    """
    def __init__(self, key): ...
    def get_payment(self, id, *, expand=False): return "def nope(): pass"
    async def list_payments(self, limit: int = 10, /, **kw): ...
    def _private(self): ...
    @property
    def name(self): ...
    @staticmethod
    def make(a, b): ...
    def multi(
        self,
        a,
        b,
    ):
        pass
    class Inner:
        def deep(self): ...
class _Hidden:
    def visible_but_private_class(self): ...
def helper(a, b=(1, 2)):
    def nested(): ...
    return 1
def _skip(): ...
# def commented(): pass
`;

test("Python: public def in public classes and modules, not _private, not properties", () => {
  const found = signatures(extractSurface("python", [{ path: "a.py", text: PYTHON }]));

  assert.deepEqual(found, ["Client.get_payment/2", "Client.list_payments/2", "Client.make/2", "Client.multi/2", "Inner.deep/0", "helper/2"]);
});

const JAVA = `package com.acme;
import java.util.List;
/** Doc: public void fake() {} */
public class Client {
    private final String key;
    public Client(String key) { this.key = key; }
    public Payment getPayment(String id, Options opts) throws IOException { return null; }
    public <T> List<T> listAll(Map<String, T> filter) { return null; }
    public static Client create(String k) { return new Client(k); }
    private void secret() {}
    void packagePrivate() {}
    protected void guard() {}
    @Override public String toString() { return ""; }
    public static class Builder { public Builder withKey(String k) { return this; } }
    public enum Mode { FAST("f") { }, SLOW("s"); public String label() { return ""; } }
    public final int count = compute(1);
}
interface Hidden { void nope(); }
public interface Api { Payment fetch(String id); default void extra(int a, int b) {} }
`;

test("Java: public methods of public classes, interface methods, not constructors or non-public", () => {
  const found = signatures(extractSurface("java", [{ path: "A.java", text: JAVA }]));

  assert.deepEqual(found, ["Api.extra/2", "Api.fetch/1", "Builder.withKey/1", "Client.create/1", "Client.getPayment/2", "Client.listAll/1", "Client.toString/0", "Mode.label/0"]);
});

const GO = `package acme

import "context"

// func Commented() {}
type Client struct{ key string }

type API interface {
	Fetch(ctx context.Context, id string) (*Payment, error)
	hidden() error
}

func NewClient(key string, opts ...Option) *Client { return &Client{key: key} }
func (c *Client) GetPayment(ctx context.Context, id string) (*Payment, error) { return nil, nil }
func (c Client) ListPayments(ctx context.Context, limit, offset int) ([]Payment, error) { return nil, nil }
func (c *Client) secret() {}
func (h *hidden) Visible() {}
func helper() {}
func Map[T any](xs []T, f func(T) T) []T { return xs }
var s = "func Fake() {}"
`;

test("Go: exported methods on exported types, exported funcs and interface methods; context is not counted", () => {
  const found = signatures(extractSurface("go", [{ path: "a.go", text: GO }]));

  assert.deepEqual(found, ["API.Fetch/1", "Client.GetPayment/1", "Client.ListPayments/2", "Map/2", "NewClient/2"]);
});

const RUST = `pub struct Client { key: String }
struct Hidden;
impl Client {
    pub fn new(key: &str) -> Self { Self { key: key.to_string() } }
    pub async fn get_payment(&self, id: &str, opts: Option<HashMap<String, i32>>) -> Result<Payment, Error> { todo!() }
    pub(crate) fn internal(&self) {}
    fn private(&self) {}
    pub fn builder<T: Into<String>>(mut self, key: T) -> Self { self }
}
impl Hidden { pub fn nope(&self) {} }
impl Default for Client { fn default() -> Self { todo!() } }
pub trait Api { fn fetch(&self, id: &str) -> Result<(), Error>; }
pub fn free(a: u8, b: u8) -> u8 { a }
fn private_free() {}
pub mod nested { pub fn inner() {} }
#[derive(Debug)]
pub enum Mode { A, B }
impl<'a> Mode { pub fn label(&self) -> &'a str { "" } }
`;

test("Rust: pub fn in impl blocks of pub types, trait methods and pub free functions; self is not counted", () => {
  const found = signatures(extractSurface("rust", [{ path: "lib.rs", text: RUST }]));

  assert.deepEqual(found, ["Api.fetch/1", "Client.builder/1", "Client.get_payment/2", "Client.new/1", "Mode.label/0", "free/2", "inner/0"]);
});

test("Rust: an impl in another file counts when the type is pub there", () => {
  const found = signatures(
    extractSurface("rust", [
      { path: "models.rs", text: "pub struct Payment { pub id: String }" },
      { path: "impls.rs", text: "impl Payment { pub fn amount(&self) -> u64 { 0 } }" },
    ]),
  );

  assert.deepEqual(found, ["Payment.amount/0"]);
});

const CSHARP = `namespace Acme.Sdk
{
    public class Client
    {
        public Client(string key) { }
        public async Task<Payment> GetPaymentAsync(string id, CancellationToken ct = default) { return null; }
        public List<Payment> ListPayments(int limit, Dictionary<string, string> filter) => null;
        public string Name { get; set; }
        public static Client Create(string key) => new Client(key);
        private void Secret() { }
        internal void Internal() { }
        protected void Guard() { }
        public static bool operator ==(Client a, Client b) => true;
        public class Nested { public void Deep() { } }
    }
    internal class Hidden { public void Nope() { } }
    public interface IApi { Payment Fetch(string id); }
    public record Rec(int A);
}
`;

test("C#: public methods of public types, interface methods; properties, constructors and operators are not methods", () => {
  const found = signatures(extractSurface("csharp", [{ path: "A.cs", text: CSHARP }]));

  assert.deepEqual(found, ["Client.Create/1", "Client.GetPaymentAsync/1", "Client.ListPayments/2", "IApi.Fetch/1", "Nested.Deep/0"]);
});

test("C#: a file-scoped namespace works", () => {
  const found = signatures(extractSurface("csharp", [{ path: "B.cs", text: "namespace X;\npublic class B { public void M() {} }\n" }]));

  assert.deepEqual(found, ["B.M/0"]);
});

test("compareSurfaces matches across naming conventions and reports missing, renamed, added and parameter changes", () => {
  const method = (owner: string, name: string, params: number): Method => ({ owner, name, params, file: "f" });
  const oldMethods = [method("Client", "getPayment", 1), method("Client", "deletePayment", 1), method("Client", "listPayments", 2), method("Client", "createPayments", 1)];
  const newMethods = [method("Client", "GetPaymentAsync", 1), method("Client", "list_payments", 1), method("Client", "createPayment", 1), method("Client", "refund", 1)];

  const result = compareSurfaces(oldMethods, newMethods);

  assert.equal(result.matched, 2);
  assert.deepEqual(result.missing.map((entry) => entry.name), ["deletePayment"]);
  assert.deepEqual(result.renamed.map((entry) => [entry.old.name, entry.new.name]), [["createPayments", "createPayment"]]);
  assert.deepEqual(result.added.map((entry) => entry.name), ["refund"]);
  assert.deepEqual(result.paramDiffs.map((entry) => [entry.old.name, [...entry.old.params], [...entry.new.params]]), [["listPayments", [2], [1]]]);
});

test("compareSurfaces matches the same method name on a differently named class and merges overloads", () => {
  const method = (owner: string, name: string, params: number): Method => ({ owner, name, params, file: "f" });

  const result = compareSurfaces([method("Client", "get", 1), method("Client", "get", 2)], [method("PaymentsClient", "get", 2)]);

  assert.equal(result.matched, 1);
  assert.equal(result.missing.length, 0);
  assert.equal(result.paramDiffs.length, 0);
});
