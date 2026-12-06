// sdkloom publish: packages for all three registries, safety checks, and uploads against local fake registries.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/run.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const root = mkdtempSync(join(REPO, ".tmp", "publish-"));
after(() => rmSync(root, { recursive: true, force: true }));

const env = process.env as Record<string, string | undefined>;

async function sdkloom(...argv: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, { cwd: root, out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out, err };
}

function setConfig(targets: string, publish: string): void {
  const path = join(root, "sdkloom.config.ts");
  const text = readFileSync(path, "utf8").replace(/  targets: .*\n(  publish: .*\n)?/, `  targets: ${targets},\n${publish === "" ? "" : `  publish: ${publish},\n`}`);
  writeFileSync(path, text);
}

const ALL = '{ typescript: { package: "petstore-sdk" }, python: { package: "petstore-sdk" }, java: { package: "com.example.petstore" } }';
const METADATA = '{ license: "Apache-2.0", homepage: "https://example.com", repository: "https://github.com/example/petstore", authors: ["Example"] }';

test("setup", async () => {
  assert.equal((await sdkloom("init")).code, 0);
  setConfig(ALL, "");
});

test("--dry-run packages every target with an SBOM and names what each registry is missing", async () => {
  const result = await sdkloom("publish", "--dry-run");

  assert.equal(result.code, 0, result.err.join("\n"));
  for (const file of ["typescript/petstore-sdk-0.1.0.tgz", "python/petstore_sdk-0.1.0-py3-none-any.whl", "java/petstore-0.1.0-bundle.zip", "typescript/bom.cdx.json", "python/bom.cdx.json", "java/bom.cdx.json"]) {
    assert.ok(existsSync(join(root, "dist", file)), file);
  }
  assert.ok(result.out.some((line) => /^dist\/typescript\/petstore-sdk-0\.1\.0\.tgz \(\d+ files, \d+\.\d kB\) → https:\/\/registry\.npmjs\.org$/.test(line)), result.out.join("\n"));
  assert.ok(result.out.includes("  missing for https://central.sonatype.com: license, homepage, repository, authors, signatures"), result.out.join("\n"));
  assert.ok(result.out.includes("dry run: nothing uploaded"));
  const bom = JSON.parse(readFileSync(join(root, "dist", "java", "bom.cdx.json"), "utf8")) as { metadata: { component: { purl: string } } };
  assert.equal(bom.metadata.component.purl, "pkg:maven/com.example/petstore@0.1.0");
});

test("variants are packaged under their own names: a py2 wheel and a Java 8 bundle with javadoc", async () => {
  setConfig('{ python: { package: "petstore-sdk", variants: { py27: {} } }, java: { package: "com.example.petstore", variants: { jdk8: {} } } }', "");
  const result = await sdkloom("publish", "--dry-run");
  setConfig(ALL, "");

  assert.equal(result.code, 0, result.err.join("\n"));
  for (const file of ["python-py27/petstore_sdk_py27-0.1.0-py2-none-any.whl", "java-jdk8/petstore-jdk8-0.1.0-bundle.zip", "python-py27/bom.cdx.json", "java-jdk8/bom.cdx.json"]) {
    assert.ok(existsSync(join(root, "dist", file)), file);
  }
});

test("uploading needs --yes, complete metadata, tokens and signatures; nothing is sent until all are there", async () => {
  const withoutYes = await sdkloom("publish");
  setConfig(ALL, METADATA);
  const withoutTokens = await sdkloom("publish", "--yes");

  assert.equal(withoutYes.code, 1);
  assert.match(withoutYes.err.join("\n"), /run sdkloom publish --yes to do it/);
  assert.equal(withoutTokens.code, 1);
  assert.deepEqual(withoutTokens.err, ["typescript: set NPM_TOKEN", "python: set PYPI_TOKEN", "java: unsigned; set SDKLOOM_GPG_KEY to sign with gpg", "java: set MAVEN_CENTRAL_TOKEN", "nothing uploaded"]);
});

test("uploads use each registry's API", async () => {
  setConfig('{ typescript: { package: "petstore-sdk" }, python: { package: "petstore-sdk" } }', METADATA);
  const received: { method: string; url: string; auth: string; body: string }[] = [];
  const server = createServer((request, response) => {
    const chunks: Uint8Array[] = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      received.push({ method: request.method ?? "", url: request.url ?? "", auth: String(request.headers["authorization"]), body: chunks.map((chunk) => new TextDecoder().decode(chunk)).join("") });
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const base = `http://127.0.0.1:${typeof address === "object" && address !== null ? address.port : 0}`;
  const saved = { ...env };
  Object.assign(env, { SDKLOOM_ALLOW_INSECURE_REGISTRY: "1", SDKLOOM_NPM_REGISTRY: `${base}/npm`, SDKLOOM_PYPI_URL: `${base}/pypi/`, NPM_TOKEN: "npm-secret", PYPI_TOKEN: "pypi-secret" });
  try {
    const result = await sdkloom("publish", "--yes");

    assert.equal(result.code, 0, result.err.join("\n"));
    assert.ok(result.out.includes(`published petstore-sdk@0.1.0: ${base}/npm/petstore-sdk`), result.out.join("\n"));
    const [npm, pypi] = received;
    assert.equal(npm?.method, "PUT");
    assert.equal(npm?.url, "/npm/petstore-sdk");
    assert.equal(npm?.auth, "Bearer npm-secret");
    const document = JSON.parse(npm?.body ?? "{}") as { "dist-tags": { latest: string }; _attachments: Record<string, { length: number }>; versions: Record<string, { license: string; dist: { integrity: string } }> };
    assert.equal(document["dist-tags"].latest, "0.1.0");
    assert.ok((document._attachments["petstore-sdk-0.1.0.tgz"]?.length ?? 0) > 1000);
    assert.equal(document.versions["0.1.0"]?.license, "Apache-2.0");
    assert.match(document.versions["0.1.0"]?.dist.integrity ?? "", /^sha512-/);
    assert.equal(pypi?.method, "POST");
    assert.equal(pypi?.auth, `Basic ${btoa("__token__:pypi-secret")}`);
    assert.match(pypi?.body ?? "", /name=":action"\r\n\r\nfile_upload/);
    assert.match(pypi?.body ?? "", /filename="petstore_sdk-0\.1\.0-py3-none-any\.whl"/);
  } finally {
    for (const key of Object.keys(env)) if (!(key in saved)) delete env[key];
    Object.assign(env, saved);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
