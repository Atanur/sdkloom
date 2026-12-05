// End-to-end for the Java target: an author adds targets.java, writes native middleware and Java tests.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { run } from "../src/run.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const root = mkdtempSync(join(REPO, ".tmp", "java-"));
after(() => rmSync(root, { recursive: true, force: true }));

async function sdkloom(...argv: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, { cwd: root, out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out, err };
}

function write(path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

function edit(path: string, change: (text: string) => string): () => void {
  const file = join(root, path);
  const original = readFileSync(file, "utf8");
  writeFileSync(file, change(original));
  return () => writeFileSync(file, original);
}

const MIDDLEWARE = [
  "final class Middlewares {",
  "    private Middlewares() {",
  "    }",
  "",
  "    static HttpResponse bearer(HttpRequest request, Next next, Context ctx) {",
  '        return next.call(request.withHeader("authorization", "Bearer " + ctx.config().get("apiKey")));',
  "    }",
  "}",
  "",
].join("\n");

const JAVA_TEST = [
  "package pets;",
  "",
  "import static com.example.petstore.runtime.Assert.assertEquals;",
  "import static com.example.petstore.runtime.Assert.assertThrows;",
  "",
  "import com.example.petstore.NotFoundException;",
  "import com.example.petstore.PetstoreClient;",
  "import com.example.petstore.runtime.Test;",
  "import com.example.petstore.testing.PetstoreExamples;",
  "import com.example.petstore.testing.PetstoreMock;",
  "import java.util.Map;",
  "",
  "public class GetPetTest {",
  "    @Test",
  "    public void returnsThePetAndSendsTheApiKey() {",
  '        PetstoreMock mock = PetstoreMock.create((builder) -> builder.apiKey("secret"));',
  '        mock.getPet().returns(PetstoreExamples.pet().id("p1").name("Rex").build());',
  "",
  '        assertEquals("Rex", mock.client().getPet("p1").name());',
  '        assertEquals("Bearer secret", mock.getPet().calls().get(0).header("authorization"));',
  "    }",
  "",
  "    @Test",
  "    public void turnsA404IntoNotFoundException() {",
  "        PetstoreMock mock = PetstoreMock.create();",
  '        mock.getPet().fails(404, Map.of("message", "no such pet"));',
  "        PetstoreClient client = mock.client();",
  "",
  '        assertThrows(NotFoundException.class, () -> client.getPet("missing"));',
  "    }",
  "}",
  "",
].join("\n");

test("setup: an initialised project", async () => {
  assert.equal((await sdkloom("init")).code, 0);
  edit("sdkloom.config.ts", (text) => text.replace('typescript: { package: "petstore-sdk" } }', 'typescript: { package: "petstore-sdk" }, java: { package: "com.example.petstore" } }'));
});

test("without native middleware the Java SDK gets the middleware transpiled from TypeScript", async () => {
  const result = await sdkloom("build");

  assert.equal(result.code, 0, result.err.join("\n"));
  assert.match(readFileSync(join(root, "generated", "java", "src", "main", "java", "com", "example", "petstore", "TranspiledMiddlewares.java"), "utf8"), /static HttpResponse bearer\(HttpRequest req, Next next, Context ctx\)/);
});

test("build writes the Java SDK in Maven layout and locks it", async () => {
  write("custom/java/Middlewares.java", MIDDLEWARE);
  const result = await sdkloom("build");

  assert.equal(result.code, 0, result.err.join("\n"));
  assert.match(result.out.join("\n"), /built generated\/java \(\d+ files\)/);
  assert.ok(existsSync(join(root, "generated", "java", "src", "main", "java", "com", "example", "petstore", "PetstoreClient.java")));
  assert.match(readFileSync(join(root, "generated", "java", "pom.xml"), "utf8"), /<groupId>com\.example<\/groupId>\s*<artifactId>petstore<\/artifactId>/);
  const lock = JSON.parse(readFileSync(join(root, "sdkloom.lock.json"), "utf8")) as { targets: Record<string, { profile: string }> };
  assert.equal(lock.targets["java"]?.profile, "java@>=11");
  assert.deepEqual((await sdkloom("build", "--check")).out, ["build is up to date"]);
});

test("test runs every scenario in Java and the author's Java tests", async () => {
  write("tests/java/pets/GetPetTest.java", JAVA_TEST);
  const result = await sdkloom("test");

  assert.equal(result.code, 0, [...result.out, ...result.err].join("\n"));
  assert.ok(result.out.some((line) => /^ +typescript +java$/.test(line)), result.out.join("\n"));
  assert.ok(result.out.some((line) => /^0001-get-pet +✓ +✓$/.test(line)), result.out.join("\n"));
  assert.ok(result.out.some((line) => /^NewPet +✓ +✓$/.test(line)) && result.out.some((line) => /^Pet +✓ +✓$/.test(line)), result.out.join("\n"));
  assert.ok(result.out.includes("tests/pets.test.ts → java: 2 of 2 tests transpiled"), result.out.join("\n"));
  assert.ok(result.out.includes("ok GetPetTest.returnsThePetAndSendsTheApiKey"), result.out.join("\n"));
  assert.ok(result.out.includes("Ran 2 tests"), result.out.join("\n"));
});

test("a scenario failing only in Java is reported for Java", async () => {
  const restore = edit("custom/java/Middlewares.java", (text) => text.replace("Bearer ", "Token "));
  const result = await sdkloom("test");
  restore();

  assert.equal(result.code, 1);
  assert.ok(result.out.some((line) => /^0001-get-pet +✓ +✗$/.test(line)), result.out.join("\n"));
  assert.ok(result.out.includes("java 0001-get-pet: expected header authorization: Bearer test, got Token test"), result.out.join("\n"));
});

test("Java tests that do not compile or fail fail the run", async () => {
  write("tests/java/pets/BrokenTest.java", "package pets;\n\npublic class BrokenTest {\n    @com.example.petstore.runtime.Test\n    public void fails() {\n        com.example.petstore.runtime.Assert.assertEquals(1, 2);\n    }\n}\n");
  const failing = await sdkloom("test");
  write("tests/java/pets/BrokenTest.java", "package pets;\n\npublic class BrokenTest {\n    int x = \"no\";\n}\n");
  const broken = await sdkloom("test");
  rmSync(join(root, "tests", "java", "pets", "BrokenTest.java"));

  assert.equal(failing.code, 1);
  assert.ok(failing.out.includes("FAILED (failures=1)"), failing.out.join("\n"));
  assert.equal(broken.code, 1);
  assert.ok(broken.out.some((line) => /BrokenTest\.java:4: error: incompatible types/.test(line)), broken.out.join("\n"));
});
