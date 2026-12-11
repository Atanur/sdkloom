// The generated Go SDK compiles with the oldest and newest Go and behaves against its own mocks.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { extract } from "@sdkloom/core";
import { edgeIr } from "../../gen-typescript/test/edge-fixture.ts";
import { typesIr } from "../../gen-typescript/test/types-fixture.ts";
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

	mock.Transport.Route("GET", "/orders/{id}", nil).ReplyJSON(200, map[string]any{"id": "2", "amount": "1", "currency": "EUR", "tags": []any{}, "created-at": "2026-01-01T00:00:00Z", "brandNew": 1, "method": map[string]any{"type": "crypto", "wallet": "w"}})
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

function typesFiles(): ReadonlyMap<string, string> {
  return generateGo({ ...input(), ir: typesIr(), middlewareSources: new Map() }).files;
}

test("the types fixture generates code that compiles", () => {
  for (const tool of GO_TOOLS) {
    const dir = join(root, tool === "go" ? "types" : "types118");
    write(dir, typesFiles());
    const built = goRun(tool, dir, ["vet", "./..."]);
    assert.equal(built.status, 0, built.output);
  }
});

test("the types fixture: pointers for recursive models, validators, base64, unknown, object variants and the Unknown variant", () => {
  const files = typesFiles();
  const models = files.get("models.go") ?? "";
  const mock = files.get("paymentsmock/mock.go") ?? "";

  // a model field that closes a cycle through models is held by pointer (a union or oneOf already is one)
  assert.match(models, /Next sdkruntime\.Opt\[\*Tree\]/);
  assert.match(models, /Parent sdkruntime\.Opt\[\*Tree\]/);
  assert.match(models, /Children \[\]Tree/);
  assert.match(models, /Parent sdkruntime\.Opt\[\*Folder\]/);
  assert.match(models, /Folder \*Folder/);
  assert.match(models, /Left Expr `/);
  assert.match(models, /sdkruntime\.Optional\(object, "next", path, sdkruntime\.ToPointer\(DecodeTree\)\)/);
  // the new primitives
  assert.match(models, /On string/);
  assert.match(models, /Blob \[\]byte/);
  assert.match(models, /Data any/);
  assert.match(models, /sdkruntime\.Required\(object, "on", path, sdkruntime\.AsDate\)/);
  assert.match(models, /sdkruntime\.Required\(object, "at", path, sdkruntime\.AsDateTime\)/);
  assert.match(models, /sdkruntime\.Required\(object, "id", path, sdkruntime\.AsUUID\)/);
  assert.match(models, /sdkruntime\.Required\(object, "data", path, sdkruntime\.NotNull\(sdkruntime\.AsUnknown\)\)/);
  assert.match(models, /sdkruntime\.Required\(object, "items", path, sdkruntime\.AsList\(sdkruntime\.AsUnknown\)\)/);
  assert.match(models, /sdkruntime\.Required\(object, "blob", path, sdkruntime\.AsBytes\)/);
  assert.match(models, /sdkruntime\.EncodeBytes\(m\.Blob\)/);
  assert.match(models, /sdkruntime\.Optional\(object, "maybe", path, sdkruntime\.Nullable\(sdkruntime\.AsUnknown\)\)/);
  // a oneOf: object variants by required keys, the Unknown field, no mismatch error for an unknown kind
  assert.match(models, /if sdkruntime\.HasKeys\(object, "field", "equals"\) \{/);
  assert.match(models, /if sdkruntime\.HasKeys\(object, "op", "clauses"\) \{/);
  assert.match(models, /Unknown any/);
  assert.match(models, /return Clause\{Unknown: value\}, nil/);
  assert.match(models, /if value\.Unknown != nil \{\n\t\treturn value\.Unknown/);
  // a oneOf as a body and a result, and of lists
  const client = files.get("client.go") ?? "";
  assert.match(client, /EncodeClause\(body\)/);
  assert.match(client, /sdkruntime\.AsList\(DecodeClause\)/);
  assert.match(client, /DecodePrincipal/);
  // examples do not recurse
  assert.match(mock, /func \(examples\) Clause\(\) payments\.Clause \{\n\tvalue := Examples\.Condition\(\)/);
  assert.match(mock, /func \(examples\) Expr\(\) payments\.Expr \{\n\treturn Examples\.Literal\(\)/);
  assert.match(mock, /Data: map\[string\]any\{\}/);
  assert.match(mock, /Blob: \[\]byte\{\}/);
});

test("a oneOf variant named Unknown is refused", () => {
  const ir = typesIr();
  const types = ir.types.map((named) => (named.name === "Principal" && named.type.kind === "oneOf" ? { ...named, type: { ...named.type, variants: [{ kind: "ref" as const, name: "Unknown" }, ...named.type.variants] } } : named));
  const withUnknown = { ...ir, types: [...types, { name: "Unknown", type: { kind: "object" as const, fields: [] } }] };
  assert.throws(() => generateGo({ ...input(), ir: withUnknown, middlewareSources: new Map() }), /variant is named Unknown/);
});

const TYPES_PROGRAM = `package main

import (
	"context"
	"encoding/json"
	"fmt"
	"reflect"
	"strings"

	"example.com/acme/payments"
	"example.com/acme/payments/paymentsmock"
)

func check(ok bool, what string) {
	if !ok {
		panic(what)
	}
}

func normal(text string) any {
	var value any
	if err := json.Unmarshal([]byte(text), &value); err != nil {
		panic(err)
	}
	return value
}

// roundTrip reads text into target, writes it back and compares the two as JSON.
func roundTrip(text string, target any) {
	if err := json.Unmarshal([]byte(text), target); err != nil {
		panic(fmt.Sprint(text, err))
	}
	again, err := json.Marshal(target)
	check(err == nil && reflect.DeepEqual(normal(string(again)), normal(text)), fmt.Sprint("round trip ", text, " -> ", string(again), err))
}

func rejects(text string, target any, want string) {
	err := json.Unmarshal([]byte(text), target)
	check(err != nil && strings.Contains(err.Error(), want), fmt.Sprint(text, " should fail with ", want, ": ", err))
}

const sample = \`{"on":"2026-02-28","at":"2026-01-01T00:00:00.5+01:00","id":"ABCDEF01-2345-6789-abcd-ef0123456789","data":{"x":[1,null,{"deep":"y"}],"z":2.50},
"maybe":null,"items":[null,1,"a",{"k":true}],"extra":{"a":null,"b":[]},"blob":"AQID","blobs":["","/+8="],"due":"2024-02-29","owner":null,"history":["2026-01-01T00:00:00Z"],"brandNew":{"n":1}}\`

func main() {
	ctx := context.Background()

	var tree payments.Tree
	roundTrip(\`{"label":"a","children":[{"label":"b","children":[],"parent":null,"x":1}],"parent":null,"next":{"label":"c","children":[]}}\`, &tree)
	next, ok := tree.Next.Get()
	check(ok && next.Label == "c" && len(tree.Children) == 1, "tree")
	var folder payments.Folder
	roundTrip(\`{"name":"f","files":[{"name":"a","folder":null},{"name":"b","folder":{"name":"g","files":[]}}],"parent":{"name":"p","files":[]}}\`, &folder)
	check(folder.Files[1].Folder != nil && folder.Files[1].Folder.Name == "g", "mutual recursion")

	var value payments.Sample
	roundTrip(sample, &value)
	check(string(value.Blob) == "\\x01\\x02\\x03" && value.Data != nil && value.Items[0] == nil && len(value.Items) == 4, "sample")
	rejectNull := strings.Replace(sample, \`"data":{\`, \`"data":null,"was":{\`, 1)
	rejects(rejectNull, &value, "$.data")
	var unpadded payments.Sample
	check(json.Unmarshal([]byte(strings.Replace(sample, \`"AQID"\`, \`"AQI"\`, 1)), &unpadded) == nil && string(unpadded.Blob) == "\\x01\\x02", "unpadded base64 is accepted")
	again, _ := json.Marshal(unpadded)
	check(strings.Contains(string(again), \`"blob":"AQI="\`), "base64 is written with padding")
	rejects(strings.Replace(sample, "2026-02-28", "2026-02-30", 1), &value, "expected an RFC 3339 date")
	rejects(strings.Replace(sample, "2026-01-01T00:00:00.5+01:00", "2026-01-01 00:00:00", 1), &value, "expected an RFC 3339 date-time")
	rejects(strings.Replace(sample, "ABCDEF01-2345", "ABCDEG01-2345", 1), &value, "expected a UUID")
	rejects(strings.Replace(sample, \`"AQID"\`, \`"AQ-_"\`, 1), &value, "$.blob: expected base64 bytes")
	rejects(strings.Replace(sample, \`"AQID"\`, \`"AQ ID"\`, 1), &value, "expected base64 bytes")

	var clause payments.Clause
	roundTrip(\`{"field":"a","equals":"b"}\`, &clause)
	check(clause.Condition != nil && clause.Group == nil && clause.Unknown == nil, "condition variant")
	roundTrip(\`{"op":"and","clauses":[{"field":"a","equals":"b"},{"op":"or","clauses":[]},{"neither":1,"x":[null]}]}\`, &clause)
	check(clause.Group != nil && clause.Group.Clauses[2].Unknown != nil, "group with an unknown clause")
	rejects(\`{"field":"a","equals":null}\`, &clause, "$.equals")
	roundTrip(\`7\`, &clause)
	check(clause.Unknown != nil, "a number no variant takes is unknown")
	roundTrip(\`["x"]\`, &clause)
	check(json.Unmarshal([]byte("null"), &clause) != nil, "null is not a oneOf value")
	rejects(\`{"field":1,"equals":"b"}\`, &clause, "$.field")

	var principal payments.Principal
	roundTrip(\`"x"\`, &principal)
	check(principal.String != nil, "string variant")
	roundTrip(\`{"id":"00000000-0000-4000-8000-000000000000","email":"e"}\`, &principal)
	check(principal.User != nil, "user variant")
	roundTrip(\`{"id":"00000000-0000-4000-8000-000000000000","members":[]}\`, &principal)
	check(principal.Team != nil, "team variant")
	roundTrip(\`{"id":"00000000-0000-4000-8000-000000000000"}\`, &principal)
	check(principal.Unknown != nil, "an object with the required fields of no variant is unknown")

	client, mock := paymentsmock.New(payments.Options{})
	mock.Transport.Route("GET", "/me", nil).ReplyJSON(200, normal(\`{"id":"00000000-0000-4000-8000-000000000000","members":["00000000-0000-4000-8000-000000000001"]}\`))
	who, err := client.Whoami(ctx)
	check(err == nil && who.Team != nil, fmt.Sprint("oneOf result ", err))
	mock.Search.Returns(payments.Clause{Condition: &payments.Condition{Field: "a", Equals: "b"}})
	found, err := client.Search(ctx, payments.Clause{Group: &payments.Group{Op: "and", Clauses: []payments.Clause{{Unknown: normal(\`{"k":[1]}\`)}}}})
	check(err == nil && found.Condition != nil, fmt.Sprint("oneOf body ", err))
	check(reflect.DeepEqual(normal(string(mock.Search.Calls()[0].Body)), normal(\`{"op":"and","clauses":[{"k":[1]}]}\`)), string(mock.Search.Calls()[0].Body))
	mock.SearchMany.Returns([]payments.Clause{paymentsmock.Examples.Clause()})
	many, err := client.SearchMany(ctx, []payments.Clause{paymentsmock.Examples.Clause()})
	check(err == nil && len(many) == 1 && many[0].Condition != nil, "list of oneOf")

	mock.Transport.Route("POST", "/expr", nil).ReplyJSON(200, normal(\`{"op":"sum","left":{"op":"lit","value":1},"right":{"op":"sum","left":{"op":"lit","value":2},"right":{"op":"lit","value":3}}}\`))
	expr, err := client.Evaluate(ctx, paymentsmock.Examples.Expr())
	sum, isSum := expr.(payments.Sum)
	check(err == nil && isSum && sum.Right.(payments.Sum).Left.(payments.Literal).Value == 2, fmt.Sprint("recursive union ", err))

	mock.GetRaw.Returns(map[string]any{"a": []any{nil, 1.5}})
	raw, err := client.GetRaw(ctx)
	rawJSON, _ := json.Marshal(raw)
	check(err == nil && string(rawJSON) == \`{"a":[null,1.5]}\`, fmt.Sprint("unknown result ", raw, err))
	rawRoute := mock.Transport.Route("POST", "/raw", nil).ReplyJSON(200, normal(\`[null,{"a":1},"s"]\`))
	list, err := client.PutRaw(ctx, normal(\`{"q":[null]}\`))
	check(err == nil && len(list) == 3 && list[0] == nil, fmt.Sprint("unknown body and list result ", err))
	check(string(rawRoute.Calls()[0].Body) == \`{"q":[null]}\`, "unknown body is sent unchanged")

	mock.GetTree.Returns(paymentsmock.Examples.Tree())
	_, err = client.GetTree(ctx, "00000000-0000-4000-8000-000000000000", payments.GetTreeParams{Since: payments.Some("2026-01-02"), At: payments.Some("2026-01-02T03:04:05Z")})
	check(err == nil && strings.Contains(mock.GetTree.Calls()[0].URL, "/trees/00000000-0000-4000-8000-000000000000?"), mock.GetTree.Calls()[0].URL)
	mock.PutSample.Returns(paymentsmock.Examples.Sample())
	_, err = client.PutSample(ctx, "00000000-0000-4000-8000-000000000000", paymentsmock.Examples.Sample(), payments.PutSampleParams{})
	check(err == nil, fmt.Sprint(err))
	fmt.Println("ok")
}
`;

for (const tool of GO_TOOLS) {
  test(`the types fixture round-trips through the generated SDK (${tool === "go" ? "latest Go" : "Go 1.18"})`, () => {
    const dir = join(root, tool === "go" ? "types-run" : "types-run118");
    write(join(dir, "sdk"), typesFiles());
    write(join(dir, "app"), new Map([["go.mod", "module app\n\ngo 1.18\n\nrequire example.com/acme/payments v0.0.0\n\nreplace example.com/acme/payments => ../sdk\n"], ["main.go", TYPES_PROGRAM]]));

    const run = goRun(tool, join(dir, "app"), ["run", "."]);
    assert.equal(run.status, 0, run.output);
    assert.equal(run.output.trim(), "ok");
  });
}
