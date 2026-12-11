import { test } from "node:test";
import assert from "node:assert/strict";
import { extract, model, post, sdk, t } from "@sdkloom/core";
import { definition } from "../../gen-typescript/test/fixture.ts";
import { parseTestFile, translateTests } from "../src/index.ts";

const { ir } = extract(definition);

const SOURCE = `import { test } from "node:test";
import assert from "node:assert/strict";
import { NotFoundError, DecodeError } from "../generated/typescript/src/index.ts";
import { examples, mockClient } from "../generated/typescript/src/testing.ts";

const order = { amount: "10.50", currency: "TRY" } as const;

test("getOrder returns the order and sends the key", async () => {
  const { client, mock } = mockClient({ apiKey: "secret" });
  mock.getOrder.returns(examples.Order({ id: "o1", amount: "10.50", method: { type: "card", last4: "4242" } }));

  const found = await client.getOrder({ id: "o 1", expand: ["a"] });

  assert.equal(found.id, "o1");
  assert.equal(found.amount, "10.50");
  assert.equal(found.note, undefined);
  assert.equal(mock.getOrder.calls[0]?.header("authorization"), "Bearer secret");
  assert.equal(mock.getOrder.calls.length, 1);
});

test("errors, raw results and decoding", async () => {
  const { client, mock } = mockClient();
  mock.getOrder.fails(404, { message: "no" });
  mock.createOrder.returns({ ...examples.Order() });
  mock.countOrders.fails(503).then.returns(3);

  await assert.rejects(client.getOrder({ id: "x" }), NotFoundError);
  assert.throws(() => mock.countOrders.returns("x"), DecodeError);
  const raw = await client.raw.countOrders();
  assert.equal(raw.response.status, 503);
});

test("lists map to plain arrays", async () => {
  const { mock } = mockClient();
  assert.deepEqual(mock.events.map((event) => event.name), []);
});

test("loops are not transpiled", async () => {
  let total = 0;
  assert.equal(total, 0);
});
`;

test("translates tests to Python unittest with typed models, decimals and JSON comparisons", () => {
  const out = translateTests(ir, parseTestFile("tests/orders.test.ts", SOURCE), { language: "python", module: "acme_payments" });

  assert.equal(out.path, "test_orders_transpiled.py");
  assert.deepEqual(out.translated, ["getOrder returns the order and sends the key", "errors, raw results and decoding", "lists map to plain arrays"]);
  assert.match(out.code, /client, mock = mock_client\(api_key="secret"\)/);
  assert.match(out.code, /mock\.create_order\.returns\(_merge\(_plain\(examples\.Order\(\)\)\)\)/);
  assert.match(out.code, /self\.assertTrue\(_strict\(_plain\(\[event\[0\] for event in mock\.events\]\), \[\]\)/);
  assert.match(out.code, /mock\.get_order\.returns\(examples\.Order\(id="o1", amount=Decimal\("10\.50"\), method=Card\(last4="4242"\)\)\)/);
  assert.match(out.code, /found = client\.get_order\("o 1", expand=\["a"\]\)/);
  assert.match(out.code, /self\.assertTrue\(_strict\(_plain\(found\.amount\), "10\.50"\)/);
  assert.match(out.code, /self\.assertTrue\(_strict\(_plain\(_opt\(found\.note\)\), None\)/);
  assert.match(out.code, /self\.assertTrue\(_strict\(_plain\(len\(mock\.get_order\.calls\)\), 1\)/);
  assert.deepEqual(out.skipped.map((item) => item.name), ["loops are not transpiled"]);
  assert.match(out.skipped[0]?.reason ?? "", /tests\/orders\.test\.ts, line 39: SL-S002 `let` is not supported in tests/);
});

test("translates the same tests to Java with builders, Params objects and assertThrows", () => {
  const out = translateTests(ir, parseTestFile("tests/orders.test.ts", SOURCE), { language: "java", javaPackage: "com.acme.payments" });

  assert.equal(out.className, "transpiled.OrdersTranspiledTest");
  assert.deepEqual(out.translated, ["getOrder returns the order and sends the key", "errors, raw results and decoding", "lists map to plain arrays"]);
  assert.match(out.code, /mock\.createOrder\(\)\.returns\(spreadAll\(Map\.of\(\), plain\(PaymentsExamples\.order\(\)\.build\(\)\)\)\);/);
  assert.match(out.code, /var mock = PaymentsMock\.create\(\(builder\) -> builder\.apiKey\("secret"\)\);/);
  assert.match(out.code, /PaymentsExamples\.order\(\)\.id\("o1"\)\.amount\(new java\.math\.BigDecimal\("10\.50"\)\)\.method\(Card\.builder\(\)\.last4\("4242"\)\.build\(\)\)\.build\(\)/);
  assert.match(out.code, /var found = client\.getOrder\("o 1", GetOrderParams\.builder\(\)\.expand\(java\.util\.Arrays\.asList\("a"\)\)\.build\(\)\);/);
  assert.match(out.code, /assertEquals\(Json\.parse\("\\"10\.50\\""\), plain\(found\.amount\(\)\)\);/);
  assert.match(out.code, /mock\.getOrder\(\)\.fails\(404, Json\.parse\("\{\\"message\\":\\"no\\"\}"\)\);/);
  assert.match(out.code, /mock\.countOrders\(\)\.fails\(503\)\.then\(\)\.returns\(3L\);/);
  assert.match(out.code, /assertThrows\(NotFoundException\.class, \(\) -> client\.getOrder\("x"\)\);/);
  assert.match(out.code, /assertThrows\(DecodeException\.class, \(\) -> mock\.countOrders\(\)\.returns\(Json\.parse\("\\"x\\""\)\)\);/);
  assert.match(out.code, /assertEquals\(Json\.parse\("503"\), plain\(raw\.response\(\)\.status\(\)\)\);/);
});

test("a file outside the subset at the top level fails as a whole", () => {
  assert.throws(() => parseTestFile("tests/x.test.ts", 'import { readFileSync } from "node:fs";\n'), /tests\/x\.test\.ts, line 1: SL-S001 only node:test, node:assert\/strict and the generated SDK can be imported/);
  assert.throws(() => parseTestFile("tests/x.test.ts", "function helper() {}\n"), /SL-S001 a test file has imports/);
});

test("a check that is weaker than the TypeScript one is skipped, not translated", () => {
  const source = `import { test } from "node:test";
import assert from "node:assert/strict";
import { NotFoundError } from "../generated/typescript/src/index.ts";
import { mockClient } from "../generated/typescript/src/testing.ts";

test("returns a condition", async () => {
  const { client } = mockClient();
  await assert.rejects(client.getOrder({ id: "x" }), (error) => {
    return error instanceof NotFoundError;
  });
});

test("uses a global regex", async () => {
  const { mock } = mockClient();
  assert.match(mock.getOrder.calls[0]?.url ?? "", /orders/g);
});
`;
  const out = translateTests(ir, parseTestFile("tests/weak.test.ts", source), { language: "python", module: "acme_payments" });

  assert.deepEqual(out.translated, []);
  assert.match(out.skipped[0]?.reason ?? "", /SL-S004 a check ends with `return true`/);
  assert.match(out.skipped[1]?.reason ?? "", /SL-S004 regular expression flags other than i are not supported/);
});

test("fields named like keywords use the generated names, and each checked rejection has its own error", () => {
  const Email = model("Email", { from: t.string(), class: t.optional(t.string()) });
  const mail = extract(sdk("Mail", { servers: { production: "https://mail.example.com" }, operations: { sendEmail: post("/emails", { body: Email, returns: model("Sent", { id: t.string() }), errors: { 422: "Invalid" } }) } })).ir;
  const source = `import { test } from "node:test";
import assert from "node:assert/strict";
import { InvalidError } from "../generated/typescript/src/index.ts";
import { mockClient } from "../generated/typescript/src/testing.ts";

test("two rejections", async () => {
  const { client, mock } = mockClient();
  mock.sendEmail.fails(422);
  await assert.rejects(client.sendEmail({ body: { from: "a@example.com", class: "x" } }), (error) => {
    assert.ok(error instanceof InvalidError);
    return true;
  });
  await assert.rejects(client.sendEmail({ body: { from: "b@example.com" } }), (error) => {
    assert.ok(error instanceof InvalidError);
    return true;
  });
});
`;
  const python = translateTests(mail, parseTestFile("tests/mail.test.ts", source), { language: "python", module: "mail" });
  assert.deepEqual(python.skipped, []);
  assert.match(python.code, /Email\(from_="a@example\.com", class_="x"\)/);

  const java = translateTests(mail, parseTestFile("tests/mail.test.ts", source), { language: "java", javaPackage: "com.example.mail" });
  assert.deepEqual(java.skipped, []);
  assert.match(java.code, /Email\.builder\(\)\.from\("a@example\.com"\)\.class_\("x"\)\.build\(\)/);
  assert.equal(java.code.match(/^\s*\{\n\s*var error = assertThrows/gm)?.length, 2);
});

// The typed languages (Go, Rust, C#) share one engine; these tests cover what the Python/Java sample above cannot say
// in a typed language: rejections, unions, bytes, requests and clocks.
const TYPED_SOURCE = `import { test } from "node:test";
import assert from "node:assert/strict";
import { ApiError, DecodeError, InvalidError, NotFoundError } from "../generated/typescript/src/index.ts";
import { examples, mockClient } from "../generated/typescript/src/testing.ts";

const card = { type: "card", last4: "4242" } as const;

test("rejections are checked by class, by content and by condition", async () => {
  const { client, mock } = mockClient();
  mock.getOrder.fails(404, { message: "no" });
  mock.createOrder.fails(422, { message: "bad" });
  mock.countOrders.fails(503);

  await assert.rejects(client.getOrder({ id: "x" }), NotFoundError);
  await assert.rejects(client.createOrder({ body: { amount: "1.00", currency: "TRY" } }), (error: unknown) => {
    assert.ok(error instanceof InvalidError);
    assert.equal(error.status, 422);
    assert.deepEqual(error.body, { message: "bad" });
    return true;
  });
  await assert.rejects(client.raw.countOrders(), (error: unknown) => error instanceof ApiError && error.retryable);
  assert.throws(() => mock.getOrder.returns("x"), DecodeError);
});

test("unions, bytes, requests and the clock", async () => {
  const { client, mock } = mockClient();
  mock.downloadReceipt.returns(new Uint8Array([37, 80]));
  mock.uploadReceipt.returns(undefined);
  mock.getOrder.returns({ ...examples.Order(), method: card, tags: ["a"] });

  assert.deepEqual(await client.downloadReceipt({ id: "o1" }), new Uint8Array([37, 80]));
  await client.uploadReceipt({ id: "o1", "x-request-id": "r1", body: new TextEncoder().encode("pdf") });
  const order = await client.getOrder({ id: "o1" });

  assert.deepEqual(order.method, card);
  assert.equal(order.tags.length, 1);
  assert.equal(mock.uploadReceipt.calls[0]?.header("x-request-id"), "r1");
  assert.match(mock.getOrder.calls[0]?.url ?? "", /\\/orders\\/o1$/i);
  assert.equal(new TextDecoder().decode(mock.uploadReceipt.calls[0]?.body as Uint8Array), "pdf");
  assert.notEqual(mock.clock.now(), 5);
});

test("outside the typed subset", async () => {
  const { client, mock } = mockClient();
  assert.equal(mock.getOrder.calls[0]?.method ?? null, "GET");
});

test("a typo in a field is caught while translating", async () => {
  const { mock } = mockClient();
  mock.getOrder.returns(examples.Order({ idd: "x" }));
});

test("a regular expression with lookahead", async () => {
  const { mock } = mockClient();
  assert.match(mock.getOrder.calls[0]?.url ?? "", /orders(?=\\/)/);
});
`;

const typedSkips = (language: string): string[] => [
  `SL-S003 null is only supported as a JSON value, a returns() argument or in a comparison`,
  `SL-S003 idd is not a field of Order`,
  `SL-S004 the regular expression /orders(?=\\/)/ is not supported in ${language} tests`,
];

const GO = { language: "go", module: "example.com/payments", packageName: "payments" } as const;

test("translates tests to Go: decoders over JSON, errors.As, one test per function", () => {
  const out = translateTests(ir, parseTestFile("tests/orders.test.ts", SOURCE), GO);

  assert.equal(out.path, "orders/transpiled_test.go");
  assert.deepEqual(out.translated, ["getOrder returns the order and sends the key", "lists map to plain arrays"]);
  assert.match(out.code, /^package transpiled$/m);
  assert.match(out.code, /func TestGetOrderReturnsTheOrderAndSendsTheKey\(t \*testing\.T\) \{\n\tdefer recoverTo\(t\)/);
  assert.match(out.code, /client, mock := paymentsmock\.New\(payments\.Options\{APIKey: "secret"\}\)/);
  assert.match(out.code, /mock\.GetOrder\.Returns\(decode\(payments\.DecodeOrder, spread\(plain\(paymentsmock\.Examples\.Order\(\)\), parse\(/);
  assert.match(out.code, /found := ok\(client\.GetOrder\(ctx, "o 1", payments\.GetOrderParams\{Expand: sdkruntime\.Some\(decode\(sdkruntime\.AsList\(sdkruntime\.AsString\), parse\("\[\\"a\\"\]"\)\)\)\}\)\)/);
  assert.match(out.code, /assertJSON\(t, plain\(found\.ID\), parse\("\\"o1\\""\), false\)/);
  assert.match(out.code, /assertJSON\(t, plain\(found\.Note\), parse\("null"\), false\)/);
  assert.match(out.code, /assertJSON\(t, plain\(at\(mock\.GetOrder\.Calls\(\), 0\)\.Header\("authorization"\)\), parse\("\\"Bearer secret\\""\), false\)/);
  assert.match(out.code, /mapOf\(mock\.Events\(\), func\(event sdkruntime\.RecordedEvent\) any \{ return plain\(event\.Name\) \}\)/);
  assert.deepEqual(out.skipped.map((item) => item.name), ["errors, raw results and decoding", "loops are not transpiled"]);
  assert.match(out.skipped[0]?.reason ?? "", /SL-S003 "x" is not a int/);
  assert.match(out.skipped[1]?.reason ?? "", /tests\/orders\.test\.ts, line 39: SL-S002 `let` is not supported in tests/);
});

test("Go: rejections use errors.As, unions are written with their tag, bytes compare as bytes", () => {
  const out = translateTests(ir, parseTestFile("tests/typed.test.ts", TYPED_SOURCE), GO);

  assert.deepEqual(out.skipped.map((item) => item.reason.replace(/^.*?: /, "").replace(/ \(see.*$/, "")), typedSkips("go"));
  assert.match(out.code, /assertIs\[\*payments\.NotFoundError\]\(t, err\)/);
  assert.match(out.code, /error_ := rejected\(errOf\(client\.CreateOrder\(ctx, decode\(payments\.DecodeNewOrder, parse\(/);
  assert.match(out.code, /assertJSON\(t, plain\(apiErr\(error_\)\.Status\), parse\("422"\), false\)/);
  assert.match(out.code, /assertIs\[\*sdkruntime\.APIError\]\(t, error_\)/);
  assert.match(out.code, /assertIs\[\*sdkruntime\.DecodeError\]\(t, thrown\(func\(\) \{ mock\.GetOrder\.Returns\(decode\(payments\.DecodeOrder, parse\("\\"x\\""\)\)\) \}\)\)/);
  assert.match(out.code, /mock\.DownloadReceipt\.Returns\(\[\]byte\{37, 80\}\)/);
  assert.match(out.code, /mock\.UploadReceipt\.ReturnsNothing\(\)/);
  assert.match(out.code, /check\(client\.UploadReceipt\(ctx, "o1", bytes\.NewReader\(\[\]byte\("pdf"\)\), payments\.UploadReceiptParams\{XRequestID: sdkruntime\.Some\("r1"\)\}\)\)/);
  assert.match(out.code, /plain\(payments\.EncodePaymentMethod\(order\.Method\)\)/);
  assert.match(out.code, /assertBytes\(t, ok\(client\.DownloadReceipt\(ctx, "o1"\)\), \[\]byte\{37, 80\}, false\)/);
  assert.match(out.code, /assertMatch\(t, at\(mock\.GetOrder\.Calls\(\), 0\)\.URL, "[^"]*orders[^"]*o1\$", true\)/);
  assert.match(out.code, /assertJSON\(t, plain\(mock\.Clock\.Now\(\)\), parse\("5"\), true\)/);
});

test("Go: names that are Go keywords or predeclared get an underscore, and names are unique", () => {
  const source = `import { test } from "node:test";
import assert from "node:assert/strict";
import { mockClient } from "../generated/typescript/src/testing.ts";

test("same name", async () => {
  const { mock } = mockClient();
  const error = mock.events.map((type) => type.name);
  assert.deepEqual(error, []);
});

test("same name", async () => {
  const { mock } = mockClient();
  assert.equal(mock.events.length, 0);
});
`;
  const out = translateTests(ir, parseTestFile("tests/names.test.ts", source), GO);

  assert.deepEqual(out.skipped, []);
  assert.match(out.code, /error_ := mapOf\(mock\.Events\(\), func\(type_ sdkruntime\.RecordedEvent\) any/);
  assert.match(out.code, /func TestSameName\(t \*testing\.T\)/);
  assert.match(out.code, /func TestSameName2\(t \*testing\.T\)/);
});


const RUST = { language: "rust", crate: "acme_payments" } as const;

test("translates tests to Rust: from_json decoders, Params structs and an Error to inspect", () => {
  const out = translateTests(ir, parseTestFile("tests/orders.test.ts", SOURCE), RUST);

  assert.equal(out.path, "tests/orders_transpiled.rs");
  assert.deepEqual(out.translated, ["getOrder returns the order and sends the key", "lists map to plain arrays"]);
  assert.match(out.code, /^use acme_payments::mock::\{examples, mock_client\};$/m);
  assert.match(out.code, /fn test_get_order_returns_the_order_and_sends_the_key\(\) \{\n    let \(client, mock\) = mock_client\(Options \{ api_key: "secret"\.to_string\(\), \.\.Default::default\(\) \}\);/);
  assert.match(out.code, /mock\.get_order\.returns\(decoded\(Order::from_json\(&spread\(plain\(&examples::order\(\)\), parse\(/);
  assert.match(out.code, /let found = client\.get_order\(&"o 1"\.to_string\(\), &GetOrderParams \{ expand: Some\(decoded\(\(\|v: &Json, p: &str\| rt::as_list\(v, p, rt::as_string\)\)\(&parse\("\[\\"a\\"\]"\), "\$"\)\)\), \.\.Default::default\(\) \}\)\.unwrap\(\);/);
  assert.match(out.code, /assert_json\(&plain\(&found\.id\.clone\(\)\), &parse\("\\"o1\\""\), false\);/);
  assert.match(out.code, /assert_json\(&plain\(&\(mock\.get_order\.calls\(\)\.len\(\) as i64\)\), &parse\("1"\), false\);/);
  assert.match(out.code, /mock\.events\(\)\.iter\(\)\.map\(\|event\| plain\(&event\.name\.clone\(\)\)\)\.collect::<Vec<Json>>\(\)/);
  assert.deepEqual(out.skipped.map((item) => item.name), ["errors, raw results and decoding", "loops are not transpiled"]);
});

test("Rust: errors are inspected by name, decode failures panic with the Error, bytes use returns_bytes", () => {
  const out = translateTests(ir, parseTestFile("tests/typed.test.ts", TYPED_SOURCE), RUST);

  assert.deepEqual(out.skipped.map((item) => item.reason.replace(/^.*?: /, "").replace(/ \(see.*$/, "")), typedSkips("rust"));
  assert.match(out.code, /let error = rejected\(client\.get_order\(&"x"\.to_string\(\), &GetOrderParams \{ \.\.Default::default\(\) \}\)\);\n\s+assert!\(error\.is\("NotFound"\), "instanceof NotFoundError"\);/);
  assert.match(out.code, /assert_json\(&plain\(&\(api_of\(&error\)\.status as i64\)\), &parse\("422"\), false\);/);
  assert.match(out.code, /rejected\(client\.raw\(\)\.count_orders\(&CallOptions::default\(\)\)\)/);
  assert.match(out.code, /assert!\(error\.api\(\)\.is_some\(\), "instanceof ApiError"\);/);
  assert.match(out.code, /let caught = thrown\(\|\| \{\n\s+mock\.get_order\.returns\(decoded\(Order::from_json\(&parse\("\\"x\\""\), "\$"\)\)\);\n\s+\}\);\n\s+assert!\(matches!\(caught, Error::Decode\(_\)\)/);
  assert.match(out.code, /mock\.download_receipt\.returns_bytes\(vec!\[37_u8, 80\]\);/);
  assert.match(out.code, /mock\.upload_receipt\.returns_nothing\(\);/);
  assert.match(out.code, /&UploadReceiptParams \{ x_request_id: Some\("r1"\.to_string\(\)\), \.\.Default::default\(\) \}/);
  assert.match(out.code, /assert_bytes\(&client\.download_receipt\(&"o1"\.to_string\(\)\)\.unwrap\(\), &vec!\[37_u8, 80\], false\);/);
  assert.match(out.code, /assert_text\(&at\(&mock\.get_order\.calls\(\), 0\)\.url\.clone\(\), "\/orders\/o1", false, true, true\);/);
});

test("Rust: assert.match is literal text only, anything a regex engine would decide is skipped", () => {
  const match = (pattern: string): string => `import { test } from "node:test";
import assert from "node:assert/strict";
import { mockClient } from "../generated/typescript/src/testing.ts";

test("m", async () => {
  const { mock } = mockClient();
  assert.match(mock.getOrder.calls[0]?.url ?? "", ${pattern});
});
`;
  const run = (pattern: string) => translateTests(ir, parseTestFile("tests/m.test.ts", match(pattern)), RUST);

  assert.match(run("/^https:\\/\\/api\\.example\\.com\\/orders$/").code, /assert_text\(.*"https:\/\/api\.example\.com\/orders", true, true, false\)/);
  assert.match(run("/orders\\?x=1/").code, /"orders\?x=1", false, false, false/);
  for (const pattern of ["/o.ders/", "/orders+/", "/(a|b)/", "/[a-z]/", "/\\d/"]) assert.match(run(pattern).skipped[0]?.reason ?? "", /SL-S004 the regular expression .* is not supported in rust tests/);
});

const CSHARP = { language: "csharp", namespace: "Acme.Payments" } as const;

test("translates tests to C#: a *Tests class of async methods, FromJson decoders and Params classes", () => {
  const out = translateTests(ir, parseTestFile("tests/orders.test.ts", SOURCE), CSHARP);

  assert.equal(out.path, "OrdersTranspiledTests.cs");
  assert.deepEqual(out.translated, ["getOrder returns the order and sends the key", "lists map to plain arrays"]);
  assert.match(out.code, /^public static class OrdersTranspiledTests$/m);
  assert.match(out.code, /public static async Task TestGetOrderReturnsTheOrderAndSendsTheKey\(\)/);
  assert.match(out.code, /var \(client, mock\) = MockClient\.Create\(new Options \{ ApiKey = "secret" \}\);/);
  assert.match(out.code, /mock\.GetOrder\.Returns\(OrdersSupport\.Decoded\(Order\.FromJson, OrdersSupport\.Spread\(OrdersSupport\.Plain\(Examples\.Order\(\)\), OrdersSupport\.Parse\(/);
  assert.match(out.code, /var found = \(await client\.GetOrderAsync\("o 1", new GetOrderParams \{ Expand = OrdersSupport\.Decoded\(\(Func<Json, string, IReadOnlyList<string>>\)\(\(v, p\) => Decode\.List\(v, p, Decode\.String\)\), OrdersSupport\.Parse\("\[\\"a\\"\]"\)\) \}\)\);/);
  assert.match(out.code, /OrdersSupport\.AssertJson\(OrdersSupport\.Plain\(found\.Id\), OrdersSupport\.Parse\("\\"o1\\""\), false\);/);
  assert.match(out.code, /OrdersSupport\.Plain\(mock\.GetOrder\.Calls\(\)\.Count\)/);
  assert.match(out.code, /mock\.Events\(\)\.Select\(@event => OrdersSupport\.Plain\(@event\.Name\)\)\.ToList\(\)/);
  assert.deepEqual(out.skipped.map((item) => item.name), ["errors, raw results and decoding", "loops are not transpiled"]);
});

test("C#: rejections are typed by exception class, a block checks the exception it got", () => {
  const out = translateTests(ir, parseTestFile("tests/typed.test.ts", TYPED_SOURCE), CSHARP);

  assert.deepEqual(out.skipped.map((item) => item.reason.replace(/^.*?: /, "").replace(/ \(see.*$/, "")), typedSkips("csharp").slice(0, 2));
  assert.match(out.code, /await TypedSupport\.Rejects<NotFoundException>\(\(\) => client\.GetOrderAsync\("x", new GetOrderParams \{  \}\)\);/);
  assert.match(out.code, /var error = await TypedSupport\.Rejects<InvalidException>\(\(\) => client\.CreateOrderAsync\(TypedSupport\.Decoded\(NewOrder\.FromJson, /);
  assert.match(out.code, /TypedSupport\.AssertJson\(TypedSupport\.Plain\(\(\(ApiException\)error\)\.Status\), TypedSupport\.Parse\("422"\), false\);/);
  assert.match(out.code, /var error = await TypedSupport\.Rejects<ApiException>\(\(\) => client\.Raw\.CountOrdersAsync\(\)\);/);
  assert.match(out.code, /TypedSupport\.Throws<DecodeException>\(\(\) => mock\.GetOrder\.Returns\(TypedSupport\.Decoded\(Order\.FromJson, TypedSupport\.Parse\("\\"x\\""\)\)\)\);/);
  assert.match(out.code, /mock\.DownloadReceipt\.ReturnsBytes\(new byte\[\] \{ 37, 80 \}\);/);
  assert.match(out.code, /mock\.UploadReceipt\.ReturnsNothing\(\);/);
  assert.match(out.code, /await client\.UploadReceiptAsync\("o1", new System\.IO\.MemoryStream\(System\.Text\.Encoding\.UTF8\.GetBytes\("pdf"\)\), new UploadReceiptParams \{ XRequestId = "r1" \}\);/);
  assert.match(out.code, /TypedSupport\.Plain\(Order\.ToJson\(order\.Method\)\)|TypedSupport\.Plain\(PaymentMethod\.ToJson\(order\.Method\)\)/);
  assert.match(out.code, /TypedSupport\.AssertBytes\(\(await client\.DownloadReceiptAsync\("o1"\)\), new byte\[\] \{ 37, 80 \}, false\);/);
  assert.match(out.code, /TypedSupport\.AssertMatch\(TypedSupport\.At\(mock\.GetOrder\.Calls\(\), 0\)\.Url, "[^"]*orders[^"]*o1\$", true\);/);
});
