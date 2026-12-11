import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { extract } from "@sdkloom/core";
import type { Ir } from "@sdkloom/ir";
import { edgeIr } from "../../gen-typescript/test/edge-fixture.ts";
import { typesIr } from "../../gen-typescript/test/types-fixture.ts";
import { definition } from "../../gen-typescript/test/fixture.ts";
import { generateJava, type JavaInput } from "../src/index.ts";

const KIT_DIR = join(import.meta.dirname, "..", "..", "..", "kits", "java");
const RUNTIME_DIR = join(KIT_DIR, "src", "dev", "sdkloom", "runtime");

const MIDDLEWARE = [
  "final class Middlewares {",
  "    private Middlewares() {",
  "    }",
  "",
  "    static HttpResponse bearer(HttpRequest request, Next next, Context ctx) {",
  '        return next.call(request.withHeader("authorization", "Bearer " + ctx.config().get("apiKey")));',
  "    }",
  "",
  "    static HttpResponse retryOnce(HttpRequest request, Next next, Context ctx) {",
  "        HttpResponse first = next.call(request);",
  "        if (first.status() != 503) {",
  "            return first;",
  "        }",
  '        ctx.emit("retry", java.util.Map.of("operation", ctx.operation().name()));',
  "        return next.call(request);",
  "    }",
  "}",
  "",
].join("\n");

function input(middleware: string | null = MIDDLEWARE): JavaInput {
  const { ir, middlewareSources } = extract(definition);
  const manifest = JSON.parse(readFileSync(join(KIT_DIR, "kit.json"), "utf8")) as { name: string; version: string; supports: string };
  const files = readdirSync(RUNTIME_DIR)
    .filter((path) => path.endsWith(".java"))
    .sort()
    .map((path) => ({ path, text: readFileSync(join(RUNTIME_DIR, path), "utf8") }));
  return {
    ir,
    kit: { name: manifest.name, version: manifest.version, supports: manifest.supports, files, release: "11", transport: "JdkTransport" },
    javaPackage: "com.acme.payments",
    groupId: "com.acme",
    artifactId: "payments",
    version: "1.2.3",
    sdkloomVersion: "0.1.0",
    source: "sdk/index.ts",
    middlewareSources,
    ...(middleware === null ? {} : { middleware }),
  };
}

const SRC = "src/main/java/com/acme/payments";

test("generates the expected files", () => {
  const paths = [...generateJava(input()).files.keys()];

  for (const path of [
    "pom.xml",
    "README.md",
    `${SRC}/PaymentsClient.java`,
    `${SRC}/Order.java`,
    `${SRC}/PaymentMethod.java`,
    `${SRC}/UnknownPaymentMethod.java`,
    `${SRC}/NotFoundException.java`,
    `${SRC}/GetOrderParams.java`,
    `${SRC}/Middlewares.java`,
    `${SRC}/testing/PaymentsMock.java`,
    `${SRC}/testing/PaymentsExamples.java`,
    `${SRC}/runtime/HttpRequest.java`,
  ]) {
    assert.ok(paths.includes(path), path);
  }
});

test("vendored kit files move to the SDK's package and carry their provenance", () => {
  const http = generateJava(input()).files.get(`${SRC}/runtime/HttpRequest.java`) ?? "";

  assert.match(http, /^package com\.acme\.payments\.runtime;$/m);
  assert.doesNotMatch(http, /dev\.sdkloom|\/\/ @block|\/\/ @end|\/\/ @source/);
  assert.match(http, /\/\/ An immutable HTTP request whose header names are matched case-insensitively\./);
  assert.match(http, /\/\/ Provenance: block http\.request · kit java 0\.1\.0 · sha256:[0-9a-f]{12}/);
});

test("the package declares no dependencies and targets Java 11", () => {
  const pom = generateJava(input()).files.get("pom.xml") ?? "";

  assert.match(pom, /<groupId>com\.acme<\/groupId>/);
  assert.match(pom, /<artifactId>payments<\/artifactId>/);
  assert.match(pom, /<version>1\.2\.3<\/version>/);
  assert.match(pom, /<maven\.compiler\.release>11<\/maven\.compiler\.release>/);
  assert.doesNotMatch(pom, /<dependencies>/);
});

test("Java 11 SDKs are named modules that export what their API exposes; the Java 8 variant has no module descriptor", () => {
  const base = input();
  const info = generateJava(base).files.get("src/main/java/module-info.java") ?? "";

  assert.match(info, /^module com\.acme\.payments \{\n    requires java\.net\.http;\n\n    exports com\.acme\.payments;\n    exports com\.acme\.payments\.runtime;\n    exports com\.acme\.payments\.testing;\n\}$/m);
  const jdk8 = generateJava({ ...base, kit: { ...base.kit, release: "8", transport: "UrlConnectionTransport" } }).files;
  assert.ok(![...jdk8.keys()].some((path) => path.endsWith("module-info.java")));
});

test("nullability annotations live in the SDK's runtime package, with no dependency, and mark accessors and setters", () => {
  const files = generateJava(input()).files;
  const nullable = files.get("src/main/java/com/acme/payments/runtime/Nullable.java") ?? "";
  const order = files.get("src/main/java/com/acme/payments/Order.java") ?? "";

  assert.match(nullable, /^package com\.acme\.payments\.runtime;$/m);
  assert.match(nullable, /@Target\(\{ElementType\.METHOD, ElementType\.PARAMETER, ElementType\.FIELD\}\)\npublic @interface Nullable \{/);
  assert.match(files.get("src/main/java/com/acme/payments/runtime/NonNull.java") ?? "", /public @interface NonNull \{/);
  assert.match(order, /@NonNull\n\s+public String id\(\) \{/);
  assert.doesNotMatch(nullable + order, /import (?!java\.|com\.acme\.payments)/);
});

test("generation is deterministic", () => {
  assert.deepEqual([...generateJava(input()).files], [...generateJava(input()).files]);
});

test("docs split on every line terminator and escape Javadoc HTML in text and tags", () => {
  const base = input();
  const text = "First <b>\nSecond\u2028Third\u0085Fourth\u2029Fifth & more";
  const ir = {
    ...base.ir,
    doc: text,
    types: base.ir.types.map((named) => (named.name === "Order" ? { ...named, doc: text } : named)),
    operations: base.ir.operations.map((operation, index) => (index === 0 ? { ...operation, doc: text, deprecated: "Use <script> & \"it\"" } : operation)),
  };
  const files = generateJava({ ...base, ir }).files;

  assert.match(files.get("README.md") ?? "", /First <b>\nSecond\nThird\nFourth\nFifth & more/);
  assert.match(files.get(`${SRC}/Order.java`) ?? "", / \* First &lt;b&gt;\n \* Second\n \* Third\n \* Fourth\n \* Fifth &amp; more/);
  assert.match(files.get(`${SRC}/PaymentsClient.java`) ?? "", / \* @deprecated Use &lt;script&gt; &amp; "it"/);
  for (const path of ["README.md", `${SRC}/Order.java`, `${SRC}/PaymentsClient.java`]) {
    assert.doesNotMatch(files.get(path) ?? "", /[\u0085\u2028\u2029]/, path);
  }
});

test("middleware is transpiled from TypeScript; methods in custom/java/Middlewares.java replace it", () => {
  const transpiled = generateJava(input(null)).files;
  const onlyBearer = "final class Middlewares {\n    static HttpResponse bearer(HttpRequest request, Next next, Context ctx) {\n        return next.call(request);\n    }\n}\n";
  const mixed = generateJava(input(onlyBearer)).files;

  assert.equal(transpiled.get(`${SRC}/Middlewares.java`), undefined);
  assert.match(transpiled.get(`${SRC}/TranspiledMiddlewares.java`) ?? "", /static HttpResponse bearer\(HttpRequest req, Next next, Context ctx\) \{\n\s+return next\.call\(req\.withHeader\("authorization", \("Bearer " \+ \(\(String\) ctx\.config\(\)\.get\("apiKey"\)\)\)\)\);/);
  assert.doesNotMatch(mixed.get(`${SRC}/TranspiledMiddlewares.java`) ?? "", /static HttpResponse bearer\(/);
  assert.match(mixed.get(`${SRC}/PaymentsClient.java`) ?? "", /MiddlewareEntry\.of\("bearer", Middlewares::bearer/);
  assert.match(mixed.get(`${SRC}/PaymentsClient.java`) ?? "", /MiddlewareEntry\.of\("retryOnce", TranspiledMiddlewares::retryOnce/);
});

test("a middleware outside the subset stops the build with the rule and the way out", () => {
  const { middlewareSources } = input(null);
  const broken = new Map([...middlewareSources].map(([name, source]) => [name, name === "retryOnce" ? "async (req, next, ctx) => { const t = Date.now(); return next(req); }" : source]));

  assert.throws(
    () => generateJava({ ...input(null), middlewareSources: broken }),
    /middleware retryOnce, line 1: SL-T010 Date is not available[\s\S]*write static HttpResponse retryOnce\(HttpRequest request, Next next, Context ctx\) in custom\/java\/Middlewares\.java/,
  );
});

const root = mkdtempSync(join(tmpdir(), "sdkloom-java-"));
after(() => rmSync(root, { recursive: true, force: true }));

const CHECK = `
import com.acme.payments.*;
import com.acme.payments.runtime.ApiException;
import com.acme.payments.runtime.CallOptions;
import com.acme.payments.runtime.DecodeException;
import com.acme.payments.runtime.RetryPolicy;
import com.acme.payments.runtime.TransportException;
import com.acme.payments.runtime.EventListener;
import com.acme.payments.runtime.Observe;
import com.acme.payments.testing.PaymentsExamples;
import com.acme.payments.testing.PaymentsMock;
import java.io.ByteArrayInputStream;
import java.math.BigDecimal;
import java.util.*;

public class Check {
    static void check(boolean condition, Object message) {
        if (!condition) throw new AssertionError(String.valueOf(message));
    }

    @SuppressWarnings({"unchecked", "deprecation"})
    public static void main(String[] args) {
        PaymentsMock mock = PaymentsMock.create();
        PaymentsClient client = mock.client();
        mock.getOrder().returns(PaymentsExamples.order().id("o1").amount(new BigDecimal("10.50")).build());
        Order order = client.getOrder("o 1", GetOrderParams.builder().expand(List.of("a")).build());
        check(order.id().equals("o1") && order.amount().equals(new BigDecimal("10.50")), order);
        check(mock.getOrder().calls().get(0).url().endsWith("/orders/o%201?expand=a"), mock.getOrder().calls().get(0).url());
        check("Bearer test".equals(mock.getOrder().calls().get(0).header("authorization")), "auth");

        Map<String, Object> raw = new LinkedHashMap<>((Map<String, Object>) PaymentsExamples.order().build().toJson());
        raw.put("currency", "EUR");
        raw.put("brandNew", 1);
        raw.put("method", Map.of("type", "crypto", "wallet", "w"));
        mock.transport().route("GET", "/orders/{id}").replyJson(200, raw);
        order = client.getOrder("2");
        check(order.currency().equals("EUR") && order.extraFields().equals(Map.of("brandNew", new BigDecimal("1"))), order);
        check(order.method() instanceof UnknownPaymentMethod && ((UnknownPaymentMethod) order.method()).tag().equals("crypto"), order.method());
        check(order.createdAt().equals("2026-01-01T00:00:00Z"), order.createdAt());

        Order full = PaymentsExamples.order().note(null).method(Card.builder().last4("4242").build()).build();
        Map<String, Object> json = (Map<String, Object>) full.toJson();
        check(json.containsKey("note") && json.get("note") == null && !json.containsKey("metadata"), json);
        check(json.get("method").equals(Map.of("type", "card", "last4", "4242")), json.get("method"));
        check(json.get("amount").equals("1.00") && json.containsKey("created-at"), json);
        check(!full.note().isPresent() && full.hasNote() && !full.metadata().isPresent(), full);
        check(Order.fromJson(json).equals(full), Order.fromJson(json));

        mock = PaymentsMock.create();
        client = mock.client();
        mock.getOrder().fails(503).then().returns(PaymentsExamples.order().id("after-retry").build());
        check(client.getOrder("3").id().equals("after-retry"), "retry");
        check(mock.events().size() == 4 && mock.events().get(0).name().equals("request.start") && mock.events().get(1).name().equals("retry") && mock.events().get(2).name().equals("request.retry") && mock.events().get(3).name().equals("request.end"), mock.events());
        // SDKL-OBS-003: several listeners and a tracer
        java.util.List<String> first = new java.util.ArrayList<>();
        java.util.List<String> second = new java.util.ArrayList<>();
        String traceparent = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";
        Observe.Tracer tracer = (name, attributes) -> new Observe.Span() {
            @Override
            public String traceparent() {
                return traceparent;
            }

            @Override
            public void end(Observe.SpanResult result) {
                first.add("span " + result.attempts());
            }
        };
        PaymentsMock traced = PaymentsMock.create((builder) -> builder.onEvent((event, fields) -> first.add(event)).onEvents(java.util.Arrays.<EventListener>asList((event, fields) -> second.add(event))).tracer(tracer));
        traced.getOrder().returns(PaymentsExamples.order().build());
        traced.client().getOrder("5");
        check(first.equals(java.util.Arrays.asList("request.start", "request.end", "span 1")) && second.equals(java.util.Arrays.asList("request.start", "request.end")), first + " " + second);
        check(traceparent.equals(traced.getOrder().calls().get(0).header("traceparent")), "traceparent");
        mock.createOrder().fails(422, Map.of("message", "bad"));
        try {
            client.createOrder(NewOrder.builder().amount(new BigDecimal("1.00")).currency("TRY").build());
            throw new AssertionError("expected InvalidException");
        } catch (InvalidException error) {
            check(error.status() == 422 && error instanceof ApiException && error.name().equals("Invalid"), error);
        }

        mock = PaymentsMock.create(builder -> builder.apiKey("other"));
        client = mock.client();
        mock.getOrder().fails(404, Map.of("message", "no"));
        try {
            client.getOrder("missing");
            throw new AssertionError("expected NotFoundException");
        } catch (NotFoundException error) {
            check(error.status() == 404 && error.body().equals(Map.of("message", "no")), error.body());
            check("Bearer other".equals(error.response() == null ? null : mock.getOrder().calls().get(0).header("authorization")), "configured key");
        }
        mock.deleteOrder().returns(null);
        client.deleteOrder("1");
        mock.uploadReceipt().returns(null);
        client.uploadReceipt("1", new ByteArrayInputStream(new byte[] {7}), UploadReceiptParams.builder().xRequestId("r1").build());
        check(Arrays.equals(mock.uploadReceipt().calls().get(0).body(), new byte[] {7}), "upload body");
        check("r1".equals(mock.uploadReceipt().calls().get(0).header("x-request-id")), "upload header");
        mock.downloadReceipt().returns(new byte[] {1, 2});
        check(Arrays.equals(client.downloadReceipt("1"), new byte[] {1, 2}), "download");
        mock.countOrders().returns(3);
        check(client.countOrders() == 3L, "count");
        check(client.raw().countOrders().response().status() == 200, "raw");
        try {
            mock.countOrders().returns("x");
            throw new AssertionError("expected DecodeException");
        } catch (DecodeException error) {
            check(error.path().equals("$"), error.path());
        }
        try {
            Order.builder().build();
            throw new AssertionError("expected a missing field");
        } catch (IllegalStateException error) {
            check(error.getMessage().equals("Order.id is required"), error.getMessage());
        }
        try {
            PaymentsClient.builder().build();
            throw new AssertionError("expected a missing apiKey");
        } catch (IllegalStateException error) {
            check(error.getMessage().equals("apiKey is required"), error.getMessage());
        }
        check(PaymentsClient.SERVERS.get("sandbox").equals("https://sandbox.example.com/v1"), PaymentsClient.SERVERS);
        // SDKL-CALL-001, SDKL-LIFE-001, SDKL-LIFE-002: call options on every method, a cancellation of its own, close()
        mock = PaymentsMock.create();
        client = mock.client();
        mock.getOrder().returns(PaymentsExamples.order().id("c1").build());
        check(client.getOrder("c", CallOptions.builder().header("x-call", "1").build()).id().equals("c1"), "call options");
        check("1".equals(mock.getOrder().calls().get(0).header("x-call")), "call header");
        check(client.getOrder("c", GetOrderParams.builder().build(), CallOptions.none()).id().equals("c1"), "params and options");
        check(client.raw().getOrder("c", CallOptions.none()).response().status() == 200, "raw options");
        com.acme.payments.runtime.Cancellation token = new com.acme.payments.runtime.Cancellation();
        token.cancel();
        try {
            client.getOrder("c", CallOptions.builder().cancellation(token).build());
            throw new AssertionError("expected a cancellation");
        } catch (TransportException error) {
            check(error.reason().equals("cancelled") && !error.retryable(), error.reason());
        }
        client.close();
        check(PaymentsClient.builder().apiKey("k").retry(RetryPolicy.retries(2)).maxRedirects(0).build() instanceof AutoCloseable, "AutoCloseable");
        System.out.println("OK");
    }
}
`;

function listJava(dir: string): string[] {
  return readdirSync(dir, { recursive: true }).filter((path) => path.endsWith(".java")).map((path) => join(dir, path));
}

for (const [label, middleware] of [["native", MIDDLEWARE], ["transpiled", null]] as const) {
test(`the generated SDK compiles for Java 11 without warnings and runs against its mocks (${label} middleware)`, () => {
  const sdk = join(root, `sdk-${label}`);
  for (const [path, text] of generateJava(input(middleware)).files) {
    mkdirSync(dirname(join(sdk, path)), { recursive: true });
    writeFileSync(join(sdk, path), text);
  }
  writeFileSync(join(root, "Check.java"), CHECK);
  const classes = join(root, `classes-${label}`);

  const compiled = spawnSync("javac", ["--release", "11", "-Xlint:all", "-Werror", "-encoding", "UTF-8", "-d", classes, ...listJava(join(sdk, "src")), join(root, "Check.java")], { encoding: "utf8" });
  assert.equal(compiled.status, 0, `${compiled.stdout}${compiled.stderr}`);
  const run = spawnSync("java", ["-cp", classes, "Check"], { encoding: "utf8" });

  assert.equal(`${run.stdout}${run.stderr}`.trim(), "OK");
});
}

const EDGE_CHECK = `
import com.acme.edge.*;
import com.acme.edge.testing.EdgeExamples;
import com.acme.edge.testing.EdgeMock;
import java.nio.charset.StandardCharsets;
import java.util.*;

public class EdgeCheck {
    static void check(boolean condition, Object message) {
        if (!condition) throw new AssertionError(String.valueOf(message));
    }

    @SuppressWarnings("unchecked")
    public static void main(String[] args) {
        Box box = EdgeExamples.box().data(List.of("a")).other("o").path("p").build();
        check(box.toString().contains("\\"data\\":[\\"a\\"]"), box);
        check(box.equals(box.toBuilder().build()) && !box.equals(box.toBuilder().other("x").build()), "equals uses the fields");
        Map<String, Object> json = (Map<String, Object>) box.toJson();
        check(json.containsKey("next") && json.get("next") == null && json.get("shape") == null && json.get("path").equals("p"), json);

        EdgeMock mock = EdgeMock.create();
        Leaf leaf = Leaf.builder().value("v").build();
        mock.putShape().returns(leaf);
        Shape shape = mock.client().putShape(leaf);
        check(shape instanceof Leaf && ((Leaf) shape).value().equals("v"), shape);
        check(new String(mock.putShape().calls().get(0).body(), StandardCharsets.UTF_8).equals("{\\"value\\":\\"v\\",\\"kind\\":\\"leaf\\"}"), "union body has its tag");
        check(((Map<String, Object>) shape.toJson()).get("kind").equals("leaf"), "a decoded variant keeps its tag");

        mock.putShapes().returns(List.of(leaf, Other.builder().size(2L).build()));
        List<Shape> shapes = mock.client().putShapes(List.of(leaf));
        check(shapes.size() == 2 && shapes.get(1) instanceof Other, shapes);
        check(new String(mock.putShapes().calls().get(0).body(), StandardCharsets.UTF_8).equals("[{\\"value\\":\\"v\\",\\"kind\\":\\"leaf\\"}]"), "list body items have tags");

        mock.putBox().returns(box);
        check(mock.client().putBox("1", box, PutBoxParams.builder().xFlag(true).build()).equals(box), "box round trip");
        check("true".equals(mock.putBox().calls().get(0).header("x-flag")), mock.putBox().calls().get(0).header("x-flag"));
        System.out.println("OK");
    }
}
`;

function edgeInput(ir = edgeIr()): JavaInput {
  return { ...input(null), ir, javaPackage: "com.acme.edge", artifactId: "edge" };
}

test("edge cases compile without warnings and behave: shadowing names, union bodies and results, null unions, backslashes", () => {
  const sdk = join(root, "edge");
  for (const [path, text] of generateJava(edgeInput()).files) {
    mkdirSync(dirname(join(sdk, path)), { recursive: true });
    writeFileSync(join(sdk, path), text);
  }
  writeFileSync(join(root, "EdgeCheck.java"), EDGE_CHECK);
  const classes = join(root, "edge-classes");

  const compiled = spawnSync("javac", ["--release", "11", "-Xlint:all", "-Werror", "-encoding", "UTF-8", "-d", classes, ...listJava(join(sdk, "src")), join(root, "EdgeCheck.java")], { encoding: "utf8" });
  assert.equal(compiled.status, 0, `${compiled.stdout}${compiled.stderr}`);
  const run = spawnSync("java", ["-cp", classes, "EdgeCheck"], { encoding: "utf8" });

  assert.equal(`${run.stdout}${run.stderr}`.trim(), "OK");
});

test("names that would not compile in Java stop generation with a clear message", () => {
  const ir = edgeIr();
  const rename = (from: string, to: string): Ir => ({ ...ir, operations: ir.operations.map((operation) => (operation.name === from ? { ...operation, name: to } : operation)) });
  const withType = (name: string): Ir => ({ ...ir, types: [...ir.types, { name, type: { kind: "object", fields: [] } }] });
  const withField = (name: string, owner = "Leaf"): Ir => ({
    ...ir,
    types: ir.types.map((named) => (named.name === owner && named.type.kind === "object" ? { ...named, type: { ...named.type, fields: [...named.type.fields, { name, type: { kind: "primitive", name: "string" }, optional: false, nullable: false }] } } : named)),
  });
  const withPathParam = (name: string): Ir => ({
    ...ir,
    operations: ir.operations.map((operation) =>
      operation.name === "putBox" ? { ...operation, path: `/boxes/{${name}}`, params: operation.params.map((param) => (param.in === "path" ? { ...param, name } : param)) } : operation,
    ),
  });

  assert.throws(() => generateJava(edgeInput(rename("putShape", "client"))), /operation client collides with EdgeMock\.client\(\); rename the operation/);
  assert.throws(() => generateJava(edgeInput(rename("putShape", "raw"))), /operation raw collides with EdgeClient\.raw\(\); rename the operation/);
  assert.throws(() => generateJava(edgeInput(withType("List"))), /type List collides with java\.util\.List; rename the model/);
  assert.throws(() => generateJava(edgeInput(withType("Builder"))), /type Builder collides with the nested Builder class; rename the model/);
  assert.throws(() => generateJava(edgeInput(withField("wait"))), /types\.Leaf\.wait: the Java name wait is reserved/);
  // An accessor that would clash with an optional field's presence method moves the presence method instead.
  assert.match(generateJava(edgeInput(withField("hasObj", "Box"))).files.get("src/main/java/com/acme/edge/Box.java") ?? "", /public boolean hasObjSet\(\)/);
  assert.throws(() => generateJava(edgeInput(withPathParam("body"))), /operations\.putBox: path parameter body collides with the body argument/);
});

test("a nullable self-reference gets null in examples instead of recursing", () => {
  const examples = generateJava(edgeInput()).files.get("src/main/java/com/acme/edge/testing/EdgeExamples.java") ?? "";

  assert.doesNotMatch(examples, /\.next\(/);
});

test("an optional field's presence method does not clash with another field's accessor", () => {
  // GitHub's page_info has an optional `next` and a required `has_next`: hasNext() would be both.
  const base = input();
  const field = (name: string, optional: boolean) => ({ name, type: { kind: "primitive", name: "string" } as const, optional, nullable: false });
  const ir = { ...base.ir, types: base.ir.types.map((named, index) => (index === 0 ? { ...named, type: { kind: "object" as const, fields: [field("next", true), field("has_next", false)] } } : named)) };
  const owner = ir.types[0]?.name ?? "";

  const source = generateJava({ ...base, ir }).files.get(`${SRC}/${owner}.java`) ?? "";

  assert.match(source, /public boolean hasNextSet\(\)/);
  assert.match(source, /public String hasNext\(\)/);
  assert.equal((source.match(/ hasNext\(\)/g) ?? []).length, 1);
});

const TYPES_CHECK = String.raw`
import com.acme.types.*;
import com.acme.types.runtime.DecodeException;
import com.acme.types.runtime.Json;
import com.acme.types.testing.TypesExamples;
import com.acme.types.testing.TypesMock;
import java.nio.charset.StandardCharsets;
import java.util.*;

public class TypesCheck {
    static void check(boolean condition, Object message) {
        if (!condition) throw new AssertionError(String.valueOf(message));
    }

    static String roundTrip(String text, java.util.function.Function<Object, com.acme.types.runtime.JsonValue> read) {
        return Json.write(read.apply(Json.parse(text)).toJson());
    }

    static void rejects(String text, java.util.function.Function<Object, com.acme.types.runtime.JsonValue> read, String message) {
        try {
            read.apply(Json.parse(text));
        } catch (DecodeException error) {
            check(error.getMessage().contains(message), error.getMessage());
            return;
        }
        throw new AssertionError("accepted " + text);
    }

    public static void main(String[] args) {
        String tree = "{\"label\":\"a\",\"children\":[{\"label\":\"b\",\"children\":[],\"parent\":null},{\"label\":\"c\",\"children\":[],\"next\":{\"label\":\"d\",\"children\":[]}}],\"parent\":null}";
        check(roundTrip(tree, Tree::fromJson).equals(tree), "tree round trip");
        check(Tree.fromJson(Json.parse(tree)).children().get(1).next().isPresent(), "recursive field");

        String sample = "{\"on\":\"2026-01-01\",\"at\":\"2026-01-01T00:00:00Z\",\"id\":\"00000000-0000-4000-8000-000000000000\",\"data\":{\"a\":[1,null,{\"b\":true}]},\"maybe\":null,"
            + "\"items\":[null,1,\"x\"],\"extra\":{\"k\":null},\"blob\":\"aGk=\",\"blobs\":[\"\",\"AA==\"],\"due\":\"2026-02-28\",\"owner\":null,\"history\":[\"2026-01-01T00:00:00Z\"],\"future\":{\"z\":[1]}}";
        String plain = sample.replace(",\"future\":{\"z\":[1]}", "");
        check(roundTrip(plain, Sample::fromJson).equals(Json.write(Json.parse(plain))), roundTrip(plain, Sample::fromJson));
        check(roundTrip(sample, Sample::fromJson).contains("\"future\":{\"z\":[1]}"), "unknown fields are written back");
        Sample decoded = Sample.fromJson(Json.parse(sample));
        check(Arrays.equals(decoded.blob(), "hi".getBytes(StandardCharsets.UTF_8)), "bytes decode");
        check(decoded.extraFields().containsKey("future"), "extra fields of nested objects are kept");
        check(decoded.equals(Sample.fromJson(Json.parse(sample))), "equals compares bytes by content");
        check(Sample.fromJson(Json.parse(sample.replace("aGk=", "aGk"))).blob().length == 2, "padding is optional");
        rejects(sample.replace("2026-01-01T00", "2026-13-01T00"), Sample::fromJson, "$.at: expected an RFC 3339 date-time");
        rejects(sample.replace("\"2026-01-01\",\"at\"", "\"2026-02-30\",\"at\""), Sample::fromJson, "$.on: expected an RFC 3339 date");
        rejects(sample.replace("00000000-0000-4000", "0000000-00000-4000"), Sample::fromJson, "$.id: expected a UUID");
        rejects(sample.replace("aGk=", "aG_="), Sample::fromJson, "$.blob: expected base64 bytes");
        rejects(sample.replace("\"data\":{\"a\":[1,null,{\"b\":true}]}", "\"data\":null"), Sample::fromJson, "$.data");
        rejects(sample.replace("\"history\":[\"2026", "\"history\":[\"x2026"), Sample::fromJson, "$.history[0]");
        Sample example = TypesExamples.sample().build();
        check(example.data() != null && example.blob().length == 0 && example.on().equals("2026-01-01"), example);

        String folder = "{\"name\":\"f\",\"files\":[{\"name\":\"x\",\"folder\":null}],\"parent\":{\"name\":\"p\",\"files\":[]}}";
        check(roundTrip(folder, Folder::fromJson).equals(folder), "mutual recursion");

        Clause condition = Clause.fromJson(Json.parse("{\"field\":\"a\",\"equals\":\"b\"}"));
        check(condition.isCondition() && !condition.isGroup() && !condition.isUnknown(), condition);
        String group = "{\"op\":\"and\",\"clauses\":[{\"field\":\"a\",\"equals\":\"b\"},{\"op\":\"or\",\"clauses\":[]}]}";
        check(Clause.fromJson(Json.parse(group)).isGroup(), "group");
        check(roundTrip(group, Clause::fromJson).equals(group), "recursive oneOf round trip");
        for (String other : new String[] {"{\"nope\":1}", "7", "\"s\"", "[1,2]", "true", "{}"}) {
            Clause unknown = Clause.fromJson(Json.parse(other));
            check(unknown.isUnknown() && roundTrip(other, Clause::fromJson).equals(other), other);
        }
        check(Clause.fromJson(Json.parse("{\"field\":\"a\"}")).isUnknown(), "an object with only some of the required fields is unknown");
        rejects("{\"field\":\"a\",\"equals\":5}", Clause::fromJson, "$.equals: expected a string");
        rejects("null", Clause::fromJson, "got null");

        Principal user = Principal.fromJson(Json.parse("{\"id\":\"00000000-0000-4000-8000-000000000000\",\"email\":\"e\"}"));
        check(user.isUser(), user);
        check(Principal.fromJson(Json.parse("{\"id\":\"00000000-0000-4000-8000-000000000000\",\"members\":[]}")).isTeam(), "team");
        check(Principal.fromJson(Json.parse("\"x\"")).isString() && Principal.fromJson(Json.parse("[1]")).isUnknown(), "string and unknown");

        Expr expr = Expr.fromJson(Json.parse("{\"op\":\"sum\",\"left\":{\"op\":\"lit\",\"value\":1.5},\"right\":{\"op\":\"lit\",\"value\":2.5}}"));
        check(expr instanceof Sum, expr);

        TypesMock mock = TypesMock.create();
        mock.search().returns(Json.parse(group));
        Clause answer = mock.client().search(condition);
        check(answer.isGroup(), "oneOf result");
        check(new String(mock.search().calls().get(0).body(), StandardCharsets.UTF_8).equals("{\"field\":\"a\",\"equals\":\"b\"}"), "oneOf body");
        mock.searchMany().returns(Json.parse("[" + group + ",{\"nope\":1}]"));
        List<Clause> many = mock.client().searchMany(List.of(condition, answer));
        check(many.size() == 2 && many.get(1).isUnknown(), many);
        check(new String(mock.searchMany().calls().get(0).body(), StandardCharsets.UTF_8).startsWith("[{\"field\""), "list of oneOf body");
        mock.whoami().returns(Json.parse("[1]"));
        check(mock.client().whoami().isUnknown(), "unknown result variant");
        mock.getRaw().returns(Json.parse("{\"a\":[null,1]}"));
        check(Json.write(mock.client().getRaw()).equals("{\"a\":[null,1]}"), "unknown result");
        mock.putRaw().returns(Json.parse("[null,\"x\"]"));
        check(mock.client().putRaw(Json.parse("{\"k\":[1]}")).size() == 2, "unknown body");
        check(new String(mock.putRaw().calls().get(0).body(), StandardCharsets.UTF_8).equals("{\"k\":[1]}"), "unknown body written unchanged");
        mock.getTree().returns(Json.parse(tree));
        check(mock.client().getTree("00000000-0000-4000-8000-000000000000").label().equals("a"), "uuid path parameter");
        System.out.println("OK");
    }
}
`;

function typesInput(): JavaInput {
  return { ...input(null), ir: typesIr(), javaPackage: "com.acme.types", artifactId: "types" };
}

test("the types fixture compiles without warnings and round-trips: recursion, unknown, bytes, dates, uuids, oneOf", () => {
  const sdk = join(root, "types");
  const files = generateJava(typesInput()).files;
  for (const [path, text] of files) {
    mkdirSync(dirname(join(sdk, path)), { recursive: true });
    writeFileSync(join(sdk, path), text);
  }
  writeFileSync(join(root, "TypesCheck.java"), TYPES_CHECK);
  const classes = join(root, "types-classes");

  const compiled = spawnSync("javac", ["--release", "11", "-Xlint:all", "-Werror", "-encoding", "UTF-8", "-d", classes, ...listJava(join(sdk, "src")), join(root, "TypesCheck.java")], { encoding: "utf8" });
  assert.equal(compiled.status, 0, `${compiled.stdout}${compiled.stderr}`);
  const run = spawnSync("java", ["-cp", classes, "TypesCheck"], { encoding: "utf8" });

  assert.equal(`${run.stdout}${run.stderr}`.trim(), "OK");
});

test("types fixture: generated source uses the validators, base64, the unknown variant and required-key checks", () => {
  const files = generateJava(typesInput()).files;
  const source = (name: string): string => files.get(`src/main/java/com/acme/types/${name}.java`) ?? "";

  const sample = source("Sample");
  assert.match(sample, /private final String on;/);
  assert.match(sample, /private final Object data;/);
  assert.match(sample, /private final byte\[\] blob;/);
  assert.match(sample, /Decode\.DATE/);
  assert.match(sample, /Decode\.DATETIME/);
  assert.match(sample, /Decode\.UUID/);
  assert.match(sample, /Decode\.BYTES/);
  assert.match(sample, /Decode\.ANY_NON_NULL/);
  assert.match(sample, /Decode\.base64\(this\.blob\)/);
  assert.match(sample, /Decode\.same\(this\.blob, that\$\.blob\)/);

  const clause = source("Clause");
  assert.match(clause, /obj\.keySet\(\)\.containsAll\(Arrays\.<String>asList\("field", "equals"\)\)/);
  assert.match(clause, /obj\.keySet\(\)\.containsAll\(Arrays\.<String>asList\("op", "clauses"\)\)/);
  assert.match(clause, /public static final class Unknown/);
  assert.match(clause, /return ofUnknown\(new Unknown\(value\)\);/);
  assert.doesNotMatch(clause, /oneOfMismatch\(path, [^)]*\), value\);\n\s*\}\n\s*return ofUnknown/);

  assert.match(source("TypesClient"), /OperationSpec\.builder\("search", "POST", "\/search"\)/);
  assert.match(source("TypesClient"), /\.decode\(Decode\.listOf\(Clause::fromJson\)\)/);
  assert.match(source("testing/TypesExamples"), /\.blob\(new byte\[0\]\)/);
});

test("a oneOf variant labelled Unknown stops generation", () => {
  const ir = typesIr();
  const clash: Ir = { ...ir, types: [...ir.types.filter((named) => named.name !== "Principal"), { name: "Unknown", type: { kind: "object", fields: [] } }, { name: "Principal", type: { kind: "oneOf", variants: [{ kind: "ref", name: "Unknown" }, { kind: "primitive", name: "string" }] } }] };

  assert.throws(() => generateJava({ ...typesInput(), ir: clash }), /variant labelled Unknown/);
});
