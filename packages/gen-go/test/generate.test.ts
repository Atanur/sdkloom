// The generated Go SDK compiles with the oldest and newest Go and behaves against its own mocks.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { extract } from "@sdkloom/core";
import { edgeIr } from "../../gen-typescript/test/edge-fixture.ts";
import { definition } from "../../gen-typescript/test/fixture.ts";
import { defaultPackage, generateGo, type GoInput } from "../src/index.ts";

const KIT_DIR = join(import.meta.dirname, "..", "..", "..", "kits", "go");

function input(middleware?: string): GoInput {
  const { ir, middlewareSources } = extract(definition);
  const manifest = JSON.parse(readFileSync(join(KIT_DIR, "kit.json"), "utf8")) as { name: string; version: string; supports: string };
  const files = readdirSync(join(KIT_DIR, "src", "sdkruntime"))
    .filter((path) => path.endsWith(".go"))
    .sort()
    .map((path) => ({ path, text: readFileSync(join(KIT_DIR, "src", "sdkruntime", path), "utf8") }));
  return {
    ir,
    kit: { name: manifest.name, version: manifest.version, supports: manifest.supports, files },
    module: "example.com/acme/payments",
    packageName: "payments",
    version: "1.2.3",
    sdkloomVersion: "0.1.0",
    source: "sdk/index.ts",
    middlewareSources,
    ...(middleware === undefined ? {} : { middleware }),
  };
}

const GO_TOOLS = ["go", join(homedir(), "sdk", "go1.18.10", "bin", "go")].filter((tool) => tool === "go" || existsSync(tool));
const root = mkdtempSync(join(tmpdir(), "sdkloom-go-"));
after(() => rmSync(root, { recursive: true, force: true }));

function write(dir: string, files: ReadonlyMap<string, string>): void {
  for (const [path, text] of files) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

function goRun(tool: string, dir: string, args: readonly string[]): { status: number | null; output: string } {
  const result = spawnSync(tool, args, { cwd: dir, encoding: "utf8", env: { ...process.env, GOTOOLCHAIN: "local", GOFLAGS: "-mod=mod", GOPROXY: "off", GOWORK: "off" } });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

test("generates the module, the package, the vendored kit and a mock package", () => {
  const paths = [...generateGo(input()).files.keys()];

  for (const path of ["go.mod", "client.go", "models.go", "errors.go", "middleware.go", "paymentsmock/mock.go", "runtime.go", "internal/sdkruntime/http.go", "README.md"]) {
    assert.ok(paths.includes(path), path);
  }
  assert.equal(generateGo(input()).files.get("go.mod"), "module example.com/acme/payments\n\ngo 1.18\n");
  assert.deepEqual([...generateGo(input()).files], [...generateGo(input()).files], "generation is deterministic");
});

test("package names come from the module path", () => {
  assert.equal(defaultPackage("github.com/acme/payments-sdk"), "paymentssdk");
  assert.equal(defaultPackage("github.com/acme/payments/v2"), "payments");
  assert.throws(() => generateGo({ ...input(), module: "Not A Module" }), /invalid Go module path/);
});

test("docs split on every line terminator, including the Unicode ones a C# comment ends at", () => {
  const base = input();
  const text = "First\nSecond\u2028Third\u0085Fourth\u2029Fifth";
  const ir = {
    ...base.ir,
    doc: text,
    types: base.ir.types.map((named) => (named.name === "Order" ? { ...named, doc: text } : named)),
    operations: base.ir.operations.map((operation, index) => (index === 0 ? { ...operation, doc: text } : operation)),
  };
  const files = generateGo({ ...base, ir }).files;

  assert.match(files.get("README.md") ?? "", /First\nSecond\nThird\nFourth\nFifth/);
  assert.match(files.get("models.go") ?? "", /\/\/ Order First\n\/\/ Second\n\/\/ Third\n\/\/ Fourth\n\/\/ Fifth/);
  for (const path of ["README.md", "models.go", "client.go", "middleware.go"]) {
    assert.doesNotMatch(files.get(path) ?? "", /[\u0085\u2028\u2029]/, path);
  }
});

test("native middleware in custom/go/middleware.go replaces the transpiled one", () => {
  const custom = 'package custom\n\nimport "sdkruntime"\n\nfunc bearer(req sdkruntime.Request, next sdkruntime.Next, ctx sdkruntime.Context) (sdkruntime.Response, error) {\n\treturn next(req.WithHeader("authorization", "Token x"))\n}\n';
  const files = generateGo(input(custom)).files;

  assert.doesNotMatch(files.get("middleware.go") ?? "", /^func bearer\(/m);
  assert.match(files.get("custom_middleware.go") ?? "", /^package payments$/m);
  assert.match(files.get("custom_middleware.go") ?? "", /"example.com\/acme\/payments\/internal\/sdkruntime"/);
});

const PROGRAM = `package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"example.com/acme/payments"
	"example.com/acme/payments/paymentsmock"
)

type fixedTracer struct{ traceparent string }

type fixedSpan struct{ traceparent string }

func (t fixedTracer) StartSpan(string, map[string]any) payments.Span { return fixedSpan{t.traceparent} }
func (s fixedSpan) Traceparent() string                                  { return s.traceparent }
func (s fixedSpan) End(payments.SpanResult)                              {}

func check(ok bool, what string) {
	if !ok {
		panic(what)
	}
}

func main() {
	ctx := context.Background()
	client, mock := paymentsmock.New(payments.Options{})
	order := paymentsmock.Examples.Order()
	order.ID = "o1"
	order.Amount = "10.50"
	mock.GetOrder.Returns(order)
	got, err := client.GetOrder(ctx, "o 1", payments.GetOrderParams{Expand: payments.Some([]string{"a"})})
	check(err == nil && got.ID == "o1" && got.Amount == "10.50", fmt.Sprint("get ", got, err))
	encoded, err := json.Marshal(got)
	check(err == nil && strings.Contains(string(encoded), "\\"created-at\\"") && strings.Contains(string(encoded), "\\"id\\":\\"o1\\""), "marshal "+string(encoded))
	var again payments.Order
	check(json.Unmarshal(encoded, &again) == nil && again.ID == "o1" && again.Amount == "10.50", "unmarshal")
	check(json.Unmarshal([]byte("{\\"id\\": 5}"), &again) != nil, "a field of the wrong kind is an error")
	call := mock.GetOrder.Calls()[0]
	check(strings.HasSuffix(call.URL, "/orders/o%201?expand=a"), call.URL)
	check(*call.Header("authorization") == "Bearer test", "auth")

	mock.Transport.Route("GET", "/orders/{id}", nil).ReplyJSON(200, map[string]any{"id": "2", "amount": "1", "currency": "EUR", "tags": []any{}, "created-at": "x", "brandNew": 1, "method": map[string]any{"type": "crypto", "wallet": "w"}})
	forward, err := client.GetOrder(ctx, "2", payments.GetOrderParams{})
	check(err == nil && forward.Currency == "EUR" && forward.ExtraFields["brandNew"] != nil, fmt.Sprint("forward ", forward, err))
	unknown, ok := forward.Method.(payments.UnknownPaymentMethod)
	check(ok && unknown.Tag == "crypto", "unknown union variant")

	client, mock = paymentsmock.New(payments.Options{})
	mock.GetOrder.Fails(503).Then().Returns(paymentsmock.Examples.Order())
	_, err = client.GetOrder(ctx, "3", payments.GetOrderParams{})
	events := mock.Events()
	check(err == nil && len(events) == 4 && events[0].Name == "request.start" && events[1].Name == "retry" && events[2].Name == "request.retry" && events[3].Name == "request.end", fmt.Sprint("retry ", err, events))

	// SDKL-OBS-003: OnEvent, OnEvents and a tracer
	var first, second []string
	traceparent := "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01"
	traced, tracedMock := paymentsmock.New(payments.Options{
		OnEvent:  func(name string, _ map[string]any) { first = append(first, name) },
		OnEvents: []payments.EventListener{func(name string, _ map[string]any) { second = append(second, name) }},
		Tracer:   fixedTracer{traceparent},
	})
	tracedMock.GetOrder.Returns(paymentsmock.Examples.Order())
	_, err = traced.GetOrder(ctx, "5", payments.GetOrderParams{})
	check(err == nil && strings.Join(first, ",") == "request.start,request.end" && strings.Join(second, ",") == "request.start,request.end", fmt.Sprint(err, first, second))
	check(*tracedMock.GetOrder.Calls()[0].Header("traceparent") == traceparent, "traceparent")

	mock.CreateOrder.Fails(422, map[string]any{"message": "bad"})
	_, err = client.CreateOrder(ctx, payments.NewOrder{Amount: "1.00", Currency: "TRY"})
	var invalid *payments.InvalidError
	var api *payments.APIError
	var byValue payments.InvalidError
	check(!errors.As(err, &byValue), "a named error is a pointer type")
	check(errors.As(err, &invalid) && invalid.Status == 422 && errors.As(err, &api) && api.Name == "Invalid", fmt.Sprint("invalid ", err))

	mock.DownloadReceipt.Returns([]byte{1, 2})
	data, err := client.DownloadReceipt(ctx, "1")
	check(err == nil && len(data) == 2, "bytes")
	mock.CountOrders.Returns(3)
	count, err := client.CountOrders(ctx)
	check(err == nil && count == 3, "count")
	mock.DeleteOrder.ReturnsNothing()
	check(client.DeleteOrder(ctx, "1") == nil, "delete")
	fmt.Println("ok")
}
`;

for (const tool of GO_TOOLS) {
  test(`the generated SDK compiles and works against its mocks (${tool === "go" ? "latest Go" : "Go 1.18"})`, () => {
    const dir = join(root, tool === "go" ? "latest" : "go118");
    write(join(dir, "sdk"), generateGo(input()).files);
    write(join(dir, "app"), new Map([["go.mod", "module app\n\ngo 1.18\n\nrequire example.com/acme/payments v0.0.0\n\nreplace example.com/acme/payments => ../sdk\n"], ["main.go", PROGRAM]]));

    const vet = goRun(tool, join(dir, "sdk"), ["vet", "./..."]);
    assert.equal(vet.status, 0, vet.output);
    const run = goRun(tool, join(dir, "app"), ["run", "."]);
    assert.equal(run.status, 0, run.output);
    assert.equal(run.output.trim(), "ok");
  });
}

test("the runtime is internal: an application cannot import it, and the SDK package re-exports what it needs", () => {
  const files = generateGo(input()).files;
  const runtime = files.get("runtime.go") ?? "";

  assert.ok(![...files.keys()].some((path) => path.startsWith("sdkruntime/")));
  for (const alias of ["APIError = sdkruntime.APIError", "Request = sdkruntime.Request", "Transport = sdkruntime.Transport", "CallOption = sdkruntime.CallOption", "Decimal = sdkruntime.Decimal"]) assert.ok(runtime.includes(alias), alias);
  assert.match(runtime, /func Some\[T any\]\(value T\) sdkruntime\.Opt\[T\] \{\n\treturn sdkruntime\.Some\(value\)/);
  const dir = join(root, "internal-rule");
  write(join(dir, "sdk"), files);
  write(join(dir, "app"), new Map([["go.mod", "module app\n\ngo 1.18\n\nrequire example.com/acme/payments v0.0.0\n\nreplace example.com/acme/payments => ../sdk\n"], ["main.go", 'package main\n\nimport "example.com/acme/payments/internal/sdkruntime"\n\nfunc main() { _ = sdkruntime.Some(1) }\n']]));
  const built = goRun("go", join(dir, "app"), ["build", "."]);
  assert.equal(built.status === 0, false);
  assert.match(built.output, /use of internal package example\.com\/acme\/payments\/internal\/sdkruntime not allowed/);
});

test("a type the SDK declares keeps its name: the runtime type behind it is not re-exported", () => {
  const base = input();
  const ir = { ...base.ir, types: [...base.ir.types, { name: "Request", type: { kind: "object" as const, fields: [] } }] };
  const files = generateGo({ ...base, ir }).files;

  assert.doesNotMatch(files.get("runtime.go") ?? "", /Request = sdkruntime\.Request/);
  assert.match(files.get("runtime.go") ?? "", /Response = sdkruntime\.Response/);
});

test("go.mod names the Go version the kit supports", () => {
  const base = input();
  assert.equal(generateGo({ ...base, kit: { ...base.kit, supports: ">=1.21" } }).files.get("go.mod"), "module example.com/acme/payments\n\ngo 1.21\n");
});

test("the edge fixture generates code that compiles", () => {
  const files = generateGo({ ...input(), ir: edgeIr(), middlewareSources: new Map() }).files;
  const dir = join(root, "edge");
  write(dir, files);
  const built = goRun("go", dir, ["build", "./..."]);
  assert.equal(built.status, 0, built.output);
});
