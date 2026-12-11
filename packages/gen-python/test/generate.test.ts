import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { extract } from "@sdkloom/core";
import { edgeIr } from "../../gen-typescript/test/edge-fixture.ts";
import { definition } from "../../gen-typescript/test/fixture.ts";
import { generatePython, type PythonInput } from "../src/index.ts";

const KIT_DIR = join(import.meta.dirname, "..", "..", "..", "kits", "python");

const MIDDLEWARE = [
  "def bearer(request, call_next, ctx):",
  '    return call_next(request.with_header("authorization", "Bearer " + ctx.config["api_key"]))',
  "",
  "",
  "def retry_once(request, call_next, ctx):",
  "    first = call_next(request)",
  "    if first.status != 503:",
  "        return first",
  '    ctx.emit("retry", {"operation": ctx.operation.name})',
  "    return call_next(request)",
  "",
].join("\n");

function input(middleware: string | null = MIDDLEWARE, syntax: "py3" | "py27" = "py3"): PythonInput {
  const { ir, middlewareSources } = extract(definition);
  const manifest = JSON.parse(readFileSync(join(KIT_DIR, "kit.json"), "utf8")) as { name: string; version: string; supports: string };
  const files = readdirSync(join(KIT_DIR, "src", "sdkloom_runtime"))
    .filter((path) => path.endsWith(".py"))
    .sort()
    .map((path) => ({ path, text: readFileSync(join(KIT_DIR, "src", "sdkloom_runtime", path), "utf8") }));
  return {
    ir,
    kit: { name: manifest.name, version: manifest.version, supports: manifest.supports, files, syntax },
    packageName: "acme-payments",
    module: "acme_payments",
    version: "1.2.3",
    sdkloomVersion: "0.1.0",
    source: "sdk/index.ts",
    middlewareSources,
    ...(middleware === null ? {} : { middleware }),
  };
}

test("generates the expected files", () => {
  const paths = [...generatePython(input()).files.keys()];

  for (const path of ["pyproject.toml", "README.md", "acme_payments/__init__.py", "acme_payments/py.typed", "acme_payments/client.py", "acme_payments/models.py", "acme_payments/errors.py", "acme_payments/middleware.py", "acme_payments/testing.py", "acme_payments/_runtime/http.py"]) {
    assert.ok(paths.includes(path), path);
  }
});

test("vendored kit blocks carry their documentation and provenance", () => {
  const http = generatePython(input()).files.get("acme_payments/_runtime/http.py") ?? "";

  assert.doesNotMatch(http, /# @block|# @end|# @source/);
  assert.match(http, /# An immutable HTTP request whose header names are matched case-insensitively\./);
  assert.match(http, /# Provenance: block http\.request · kit python 0\.1\.0 · sha256:[0-9a-f]{12}/);
});

test("the package declares no dependencies", () => {
  const pyproject = generatePython(input()).files.get("pyproject.toml") ?? "";

  assert.match(pyproject, /name = "acme-payments"/);
  assert.match(pyproject, /requires-python = ">=3\.8"/);
  assert.match(pyproject, /dependencies = \[\]/);
});

test("the package builds with any PEP 517 front end and tells type checkers it targets Python 3.8", () => {
  const pyproject = generatePython(input()).files.get("pyproject.toml") ?? "";

  assert.match(pyproject, /^\[build-system\]\nrequires = \["setuptools>=61"\]\nbuild-backend = "setuptools\.build_meta"$/m);
  assert.match(pyproject, /^\[tool\.setuptools\.packages\.find\]\ninclude = \["acme_payments\*"\]$/m);
  assert.match(pyproject, /^"acme_payments" = \["py\.typed"\]$/m);
  assert.match(pyproject, /^\[tool\.pyright\]\npythonVersion = "3\.8"\ndefineConstant = \{ PY2 = false \}\nreportPossiblyUnboundVariable = false$/m);
  const py27 = generatePython(input(MIDDLEWARE, "py27")).files.get("pyproject.toml") ?? "";
  assert.match(py27, /^requires = \["setuptools"\]$/m);
  assert.doesNotMatch(py27, /tool\.pyright/);
});

test("annotations are valid for type checkers on Python 3.8: Optional for None defaults and nullable fields, no X | Y", () => {
  const files = generatePython(input()).files;
  const client = files.get("acme_payments/client.py") ?? "";
  const models = files.get("acme_payments/models.py") ?? "";

  assert.doesNotMatch(models, /\| None/);
  assert.match(models, /note: "Optional\[str\]" = UNSET/);
  // Every parameter that defaults to None says Optional: PEP 484 forbids an implicit Optional.
  for (const parameter of client.match(/\b\w+: [^=,)]+ = None\b/g) ?? []) assert.match(parameter, /: (Optional\[|Any\b)/, parameter);
  assert.match(models, /from typing import Any, Dict, Iterable, List, Optional, Union/);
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
  const files = generatePython({ ...base, ir }).files;

  assert.match(files.get("README.md") ?? "", /First\nSecond\nThird\nFourth\nFifth/);
  assert.match(files.get("acme_payments/models.py") ?? "", /First\n {4}Second\n {4}Third\n {4}Fourth\n {4}Fifth/);
  for (const path of ["README.md", "acme_payments/models.py", "acme_payments/client.py", "acme_payments/middleware.py"]) {
    assert.doesNotMatch(files.get(path) ?? "", /[\u0085\u2028\u2029]/, path);
  }
});

test("generation is deterministic", () => {
  assert.deepEqual([...generatePython(input()).files], [...generatePython(input()).files]);
});

test("middleware is transpiled from TypeScript; functions in custom/python/middleware.py replace it", () => {
  const transpiled = generatePython(input(null)).files.get("acme_payments/middleware.py") ?? "";
  const mixed = generatePython(input("def bearer(request, call_next, ctx):\n    return call_next(request)\n")).files.get("acme_payments/middleware.py") ?? "";

  assert.match(transpiled, /^def bearer\(req, next, ctx\):\n    return next\(req\.with_header\("authorization", \("Bearer " \+ ctx\.config\["api_key"\]\)\)\)$/m);
  assert.match(transpiled, /^def retry_once\(req, next, ctx\):$/m);
  assert.doesNotMatch(mixed, /^def bearer\(req, next, ctx\):$/m);
  assert.match(mixed, /^def retry_once\(req, next, ctx\):$/m);
  assert.match(mixed, /# Copied from custom\/python\/middleware\.py\.\ndef bearer\(request, call_next, ctx\):/);
});

test("a middleware outside the subset stops the build with the rule and the way out", () => {
  const { middlewareSources } = input(null);
  const broken = new Map([...(middlewareSources ?? new Map<string, string>())].map(([name, source]) => [name, name === "retryOnce" ? "async (req, next, ctx) => { const t = Date.now(); return next(req); }" : source]));

  assert.throws(
    () => generatePython({ ...input(null), middlewareSources: broken }),
    /middleware retryOnce, line 1: SL-T010 Date is not available[\s\S]*write def retry_once\(request, call_next, ctx\) in custom\/python\/middleware\.py/,
  );
  assert.doesNotThrow(() => generatePython({ ...input("def retry_once(request, call_next, ctx):\n    return call_next(request)\n"), middlewareSources: broken }));
});

test("py27 syntax writes plain code that Python 2.7 parses: no annotations, dataclasses or keyword-only parameters", () => {
  const files = generatePython({ ...input(null, "py27"), kit: { ...input(null, "py27").kit, supports: ">=2.7 <3" } }).files;
  const generated = [...files].filter(([path]) => path.endsWith(".py") && !path.includes("/_runtime/") && !path.endsWith("__init__.py"));

  for (const [path, text] of generated) {
    const lines = text.split("\n");
    assert.equal(lines[1], "# -*- coding: utf-8 -*-", path);
    assert.ok(text.includes("from __future__ import absolute_import, division, unicode_literals"), path);
    assert.doesNotMatch(text, /from __future__ import annotations|@dataclass|^\s*def [^\n]*(->|\*,|: [A-Z][A-Za-z\[\], .]*[,)=])/m, path);
  }
  assert.match(files.get("acme_payments/models.py") ?? "", /^class Order\(Record\):$/m);
  assert.match(files.get("pyproject.toml") ?? "", /^requires-python = ">=2\.7, <3"$/m);
});

const root = mkdtempSync(join(tmpdir(), "sdkloom-py-"));
after(() => rmSync(root, { recursive: true, force: true }));

for (const [label, middleware, syntax] of [["native", MIDDLEWARE, "py3"], ["transpiled", null, "py3"], ["py27-syntax", null, "py27"]] as const) {
test(`the generated SDK runs against its mocks (${label} middleware)`, () => {
  const dir = join(root, label);
  for (const [path, text] of generatePython(input(middleware, syntax)).files) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  const script = [
    "import sys",
    `sys.path.insert(0, ${JSON.stringify(dir)})`,
    "from decimal import Decimal",
    "from acme_payments import ApiError, InvalidError, NotFoundError, NewOrder, UnknownPaymentMethod, DecodeError",
    "from acme_payments.testing import examples, mock_client",
    "",
    "client, mock = mock_client()",
    'mock.get_order.returns(examples.Order(id="o1", amount=Decimal("10.50")))',
    'order = client.get_order("o 1", expand=["a"])',
    'assert order.id == "o1" and order.amount == Decimal("10.50"), order',
    'assert mock.get_order.calls[0].url.endswith("/orders/o%201?expand=a"), mock.get_order.calls[0].url',
    'assert mock.get_order.calls[0].header("authorization") == "Bearer test"',
    "",
    'mock.transport.route("GET", "/orders/{id}").reply(200, json=dict(examples.Order().to_json(), currency="EUR", brandNew=1, method={"type": "crypto", "wallet": "w"}))',
    'order = client.get_order("2")',
    'assert order.currency == "EUR" and order.extra_fields == {"brandNew": 1}, order',
    'assert isinstance(order.method, UnknownPaymentMethod) and order.method.tag == "crypto", order.method',
    "",
    "client, mock = mock_client()",
    'mock.get_order.fails(503).then.returns(examples.Order(id="after-retry"))',
    'assert client.get_order("3").id == "after-retry"',
    'assert [event[0] for event in mock.events] == ["request.start", "retry", "request.retry", "request.end"], mock.events',
    "",
    "# SDKL-OBS-003: one listener, a list of listeners and a tracer",
    "one = []",
    "client, mock = mock_client(on_event=lambda name, fields: one.append(name))",
    "mock.get_order.returns(examples.Order())",
    'client.get_order("4")',
    'assert one == ["request.start", "request.end"], one',
    "first, second = [], []",
    'traceparent = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01"',
    "",
    "class FixedTracer(object):",
    "    def start_span(self, name, attributes):",
    "        class Span(object):",
    "            def end(self, result):",
    "                first.append(result.attempts)",
    "",
    "        span = Span()",
    "        span.traceparent = traceparent",
    "        return span",
    "",
    "client, mock = mock_client(on_event=[lambda name, fields: first.append(name), lambda name, fields: second.append(name)], tracer=FixedTracer())",
    "mock.get_order.returns(examples.Order())",
    'client.get_order("5")',
    'assert first == ["request.start", "request.end", 1] and second == ["request.start", "request.end"], (first, second)',
    'assert mock.get_order.calls[0].header("traceparent") == traceparent',
    'mock.create_order.fails(422, {"message": "bad"})',
    "try:",
    '    client.create_order(NewOrder(amount=Decimal("1.00"), currency="TRY"))',
    "    raise SystemExit('expected InvalidError')",
    "except InvalidError as error:",
    "    assert error.status == 422 and isinstance(error, ApiError)",
    "",
    "client, mock = mock_client()",
    'mock.get_order.fails(404, {"message": "no"})',
    "try:",
    '    client.get_order("missing")',
    "    raise SystemExit('expected NotFoundError')",
    "except NotFoundError as error:",
    "    assert error.status == 404 and error.body == {'message': 'no'}",
    "mock.delete_order.returns(None)",
    "import warnings",
    "with warnings.catch_warnings(record=True) as caught:",
    '    warnings.simplefilter("always")',
    '    assert client.delete_order("1") is None',
    "assert [w.category for w in caught] == [DeprecationWarning]",
    "mock.upload_receipt.returns(None)",
    'client.upload_receipt("1", iter([b"\\x07"]), x_request_id="r1")',
    'assert mock.upload_receipt.calls[0].body == b"\\x07" and mock.upload_receipt.calls[0].header("x-request-id") == "r1"',
    'mock.download_receipt.returns(b"\\x01\\x02")',
    'assert client.download_receipt("1") == b"\\x01\\x02"',
    "mock.count_orders.returns(3)",
    "assert client.count_orders() == 3",
    "assert client.raw.count_orders().response.status == 200",
    "try:",
    '    mock.count_orders.returns("x")',
    "    raise SystemExit('expected DecodeError')",
    "except DecodeError:",
    "    pass",
    "print('OK')",
  ].join("\n");
  writeFileSync(join(dir, "check.py"), script);
  const result = spawnSync("python3", ["-I", join(dir, "check.py")], { encoding: "utf8", timeout: 60_000 });

  assert.equal(`${result.stdout}${result.stderr}`.trim(), "OK");
});
}

const EDGE_CHECK = [
  "import sys, json",
  `sys.path.insert(0, ${JSON.stringify(join(root, "edge"))})`,
  "from edge import Box, Leaf, Other, UnknownShape",
  "from edge.testing import examples, mock_client",
  "",
  'box = examples.Box(data=["a"])',
  'assert box.next is None and box.shape is None and box.to_json()["next"] is None, box',
  'full = Box(data=["a"], other="o", path="p", value="v", shape=None, next=None, shapes=None)',
  'assert full.to_json()["shapes"] is None and full.to_json()["shape"] is None, full.to_json()',
  "client, mock = mock_client()",
  'leaf = Leaf(value="v")',
  "mock.put_shape.returns(leaf)",
  "shape = client.put_shape(leaf)",
  "assert isinstance(shape, Leaf) and shape.value == 'v', shape",
  'assert json.loads(mock.put_shape.calls[0].body) == {"value": "v", "kind": "leaf"}, mock.put_shape.calls[0].body',
  'mock.put_shape.returns({"kind": "other", "size_px": 2})',
  "assert client.put_shape(leaf) == Other(size=2)",
  'assert Other(size=2).to_json() == {"size_px": 2}, Other(size=2).to_json()',
  "mock.put_shapes.returns([leaf, Other(size=2)])",
  "shapes = client.put_shapes([leaf])",
  "assert isinstance(shapes[1], Other), shapes",
  'assert json.loads(mock.put_shapes.calls[0].body) == [{"value": "v", "kind": "leaf"}]',
  "mock.put_box.returns(full)",
  'assert client.put_box("1", full, x_flag=True) == full',
  'assert mock.put_box.calls[0].header("x-flag") == "true", mock.put_box.calls[0].header("x-flag")',
  "print('OK')",
].join("\n");

test("edge cases: union bodies and results, null unions, shadowing names, quotes in docs, nullable self-reference", () => {
  const sdk = join(root, "edge");
  for (const [path, text] of generatePython({ ...input(""), ir: edgeIr(), packageName: "edge", module: "edge" }).files) {
    mkdirSync(dirname(join(sdk, path)), { recursive: true });
    writeFileSync(join(sdk, path), text);
  }
  writeFileSync(join(root, "edge_check.py"), EDGE_CHECK);
  const result = spawnSync("python3", ["-I", join(root, "edge_check.py")], { encoding: "utf8" });

  assert.equal(`${result.stdout}${result.stderr}`.trim(), "OK");
});

test("without async the package has no async client, runtime module or async mock", () => {
  const files = generatePython(input()).files;
  const text = [...files.values()].join("\n");

  assert.ok(!files.has("acme_payments/_runtime/aio.py"));
  assert.doesNotMatch(text, /AsyncPaymentsClient|async def|async_mock_client|_runtime\.aio/);
});

test("async: true adds the async client next to the blocking one and says what it does", () => {
  const files = generatePython({ ...input(), async: true }).files;
  const client = files.get("acme_payments/client.py") ?? "";

  assert.ok(files.has("acme_payments/_runtime/aio.py"));
  assert.match(client, /^class AsyncPaymentsClient:$/m);
  assert.match(client, /^    async def get_order\(self, id: str, \*, expand: List\[str\] = UNSET, options: Optional\[CallOptions\] = None\) -> Order:$/m);
  assert.match(client, /worker threads/);
  assert.match(files.get("acme_payments/__init__.py") ?? "", /AsyncPaymentsClient/);
  assert.match(files.get("acme_payments/testing.py") ?? "", /^def async_mock_client\(/m);
  assert.match(files.get("pyproject.toml") ?? "", /dependencies = \[\]/);
  assert.deepEqual([...generatePython({ ...input(), async: true }).files], [...generatePython({ ...input(), async: true }).files]);
});

test("async: true is refused for py27 syntax with the way out", () => {
  const py27 = input(null, "py27");

  assert.throws(() => generatePython({ ...py27, async: true, kit: { ...py27.kit, supports: ">=2.7 <3" } }), /async[\s\S]*Python 2\.7[\s\S]*(remove|without)/i);
});

const ASYNC_CHECK = [
  "import asyncio, sys, threading",
  `sys.path.insert(0, ${JSON.stringify(join(root, "async"))})`,
  "from decimal import Decimal",
  "from acme_payments import AsyncPaymentsClient, NotFoundError, NewOrder",
  "from acme_payments.testing import async_mock_client, examples",
  "",
  "async def main():",
  "    client, mock = async_mock_client()",
  "    assert isinstance(client, AsyncPaymentsClient)",
  '    mock.get_order.returns(examples.Order(id="o1", amount=Decimal("10.50")))',
  '    order = await client.get_order("o 1", expand=["a"])',
  '    assert order.id == "o1" and order.amount == Decimal("10.50"), order',
  '    assert mock.get_order.calls[0].url.endswith("/orders/o%201?expand=a")',
  '    assert mock.get_order.calls[0].header("authorization") == "Bearer test"',
  "    raw = await client.raw.get_order(\"o 1\")",
  "    assert raw.response.status == 200 and raw.data.id == 'o1'",
  "",
  "    client, mock = async_mock_client()",
  '    mock.get_order.fails(503).then.returns(examples.Order(id="after-retry"))',
  '    assert (await client.get_order("3")).id == "after-retry"',
  '    assert [event[0] for event in mock.events] == ["request.start", "retry", "request.retry", "request.end"], mock.events',
  "",
  "    client, mock = async_mock_client()",
  '    mock.get_order.fails(404, {"message": "no"})',
  "    try:",
  '        await client.get_order("missing")',
  "        raise SystemExit('expected NotFoundError')",
  "    except NotFoundError as error:",
  "        assert error.status == 404",
  "    mock.count_orders.returns(3)",
  "    assert await client.count_orders() == 3",
  "    # two calls at once do not wait for each other's blocking work",
  "    results = await asyncio.gather(client.count_orders(), client.count_orders())",
  "    assert results == [3, 3]",
  "asyncio.run(main())",
  "print('OK')",
].join("\n");

test("the async client runs against its mocks", () => {
  const dir = join(root, "async");
  for (const [path, text] of generatePython({ ...input(null), async: true }).files) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  writeFileSync(join(dir, "check.py"), ASYNC_CHECK);
  const result = spawnSync("python3", ["-I", join(dir, "check.py")], { encoding: "utf8", timeout: 60_000 });

  assert.equal(`${result.stdout}${result.stderr}`.trim(), "OK");
});

const LIFECYCLE_CHECK = [
  "import asyncio, json, sys",
  `sys.path.insert(0, ${JSON.stringify(join(root, "lifecycle"))})`,
  "from acme_payments import AsyncPaymentsClient, CallOptions, PaymentsClient, RetryPolicy",
  "from acme_payments._runtime.http import HttpResponse",
  "",
  "closed = []",
  "class Mine:",
  "    def __call__(self, request, options):",
  "        seen.append((request.method, request.header('idempotency-key'), options.timeout_ms))",
  "        ok = json.dumps({'id': 'o1', 'amount': '1.50', 'currency': 'TRY', 'tags': []}).encode()",
  "        return HttpResponse(503, (), b'') if len(seen) < 2 else HttpResponse(200, (), ok)",
  "    def close(self):",
  "        closed.append(1)",
  "seen = []",
  "with PaymentsClient(api_key='k', transport=Mine(), retry=RetryPolicy(max_retries=1, initial_delay_ms=1, jitter=False), max_redirects=2) as client:",
  "    assert client.raw._runtime.max_redirects == 2 and client.raw._runtime.retry.max_retries == 1",
  "    try:",
  "        client.get_order('o1', options=CallOptions(idempotency_key='z'))",
  "    except Exception as error:",
  "        assert type(error).__name__ == 'DecodeError', error  # the second attempt got the 200 whose body is not an order",
  "    assert [item[1] for item in seen] == ['z', 'z'], seen",
  "assert closed == [], 'a transport the user passed in is theirs to close'",
  "default = PaymentsClient(api_key='k')",
  "assert hasattr(default.raw._runtime.transport, 'close')",
  "default.close()",
  "async def main():",
  "    async with AsyncPaymentsClient(api_key='k') as async_client:",
  "        assert async_client.raw._runtime.max_redirects == 5",
  "asyncio.run(main())",
  "print('OK')",
].join("\n");

test("clients close, are context managers, and take retry and max_redirects", () => {
  const dir = join(root, "lifecycle");
  for (const [path, text] of generatePython({ ...input(null), async: true }).files) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  writeFileSync(join(dir, "check.py"), LIFECYCLE_CHECK);
  const result = spawnSync("python3", ["-I", join(dir, "check.py")], { encoding: "utf8", timeout: 60_000 });

  assert.equal(`${result.stdout}${result.stderr}`.trim(), "OK");
  const client = generatePython({ ...input(null), async: true }).files.get("acme_payments/client.py") ?? "";
  assert.match(client, /^    def close\(self\) -> None:$/m);
  assert.match(client, /^    async def aclose\(self\) -> None:$/m);
  assert.match(client, /retry: Optional\[RetryPolicy\] = None, max_redirects: int = DEFAULT_MAX_REDIRECTS/);
});

const ASYNC_EDGE_CHECK = [
  "import asyncio, sys",
  `sys.path.insert(0, ${JSON.stringify(join(root, "edge-async"))})`,
  "from edge import AsyncEdgeClient, ServerSentEvent",
  "from edge.testing import async_mock_client, examples",
  "",
  "async def main():",
  "    client, mock = async_mock_client()",
  '    mock.watch_log.returns([ServerSentEvent("message", "", "a"), ServerSentEvent("message", "", "b")])',
  "    seen = [event.data async for event in client.watch_log()]",
  "    assert seen == ['a', 'b'], seen",
  "    stream = client.watch_log()",
  "    first = await stream.__anext__()",
  "    await stream.aclose()",
  "    assert first.data == 'a'",
  '    mock.list_shapes.returns({"shapes": [{"kind": "other", "size_px": 1}], "cursor": None})',
  "    items = [item async for item in client.list_shapes_all(limit=5)]",
  "    assert len(items) == 1 and items[0].size == 1, items",
  '    mock.get_box.returns(examples.Box(data=[], other="ready", path="p", value="v"))',
  '    mock.start_box.returns(examples.Box(data=[], other="pending", path="p", value="v"))',
  '    done = await client.start_box_and_wait(examples.Box())',
  "    assert done.other == 'ready', done",
  "asyncio.run(main())",
  "print('OK')",
].join("\n");

test("edge cases of the async client: event streams, pagination and waiting", () => {
  const sdk = join(root, "edge-async");
  for (const [path, text] of generatePython({ ...input(""), ir: edgeIr(), packageName: "edge", module: "edge", async: true }).files) {
    mkdirSync(dirname(join(sdk, path)), { recursive: true });
    writeFileSync(join(sdk, path), text);
  }
  writeFileSync(join(root, "edge_async_check.py"), ASYNC_EDGE_CHECK);
  const result = spawnSync("python3", ["-I", join(root, "edge_async_check.py")], { encoding: "utf8", timeout: 60_000 });

  assert.equal(`${result.stdout}${result.stderr}`.trim(), "OK");
});
