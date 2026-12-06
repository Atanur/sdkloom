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
  assert.match(out.code, /mock\.create_order\.returns\(\{\*\*_plain\(examples\.Order\(\)\)\}\)/);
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
