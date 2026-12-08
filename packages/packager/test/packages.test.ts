// Every package is installed the way its users install it and then used.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { extract } from "@sdkloom/core";
import { generateJava } from "../../gen-java/src/index.ts";
import { generatePython } from "../../gen-python/src/index.ts";
import { generateTypeScript } from "../../gen-typescript/src/index.ts";
import { definition, loadKit } from "../../gen-typescript/test/fixture.ts";
import { nugetPackage, cycloneDx, developerConnection, licenseUrl, mavenBundle, publishablePom, npmPackage, purl, pythonWheel, type PackageMetadata } from "../src/index.ts";

const root = mkdtempSync(join(tmpdir(), "sdkloom-packages-"));
after(() => rmSync(root, { recursive: true, force: true }));

const KITS = join(import.meta.dirname, "..", "..", "..", "kits");
const { ir, middlewareSources } = extract(definition);
const METADATA: PackageMetadata = { description: "Payments API.", license: "Apache-2.0", homepage: "https://example.com/sdk", repository: "https://github.com/acme/sdk", authors: ["Acme"] };

function kitFiles(dir: string, extension: string): { path: string; text: string }[] {
  return readdirSync(dir).filter((path) => path.endsWith(extension)).sort().map((path) => ({ path, text: readFileSync(join(dir, path), "utf8") }));
}

function writeTree(base: string, files: ReadonlyMap<string, string | Uint8Array>): void {
  for (const [path, content] of files) {
    mkdirSync(dirname(join(base, path)), { recursive: true });
    writeFileSync(join(base, path), content);
  }
}

test("the npm tarball installs into node_modules and runs as plain JavaScript", () => {
  const files = generateTypeScript({ ir, middlewareSources, kit: loadKit(), packageName: "@acme/payments", version: "1.2.3", sdkloomVersion: "0.1.0", source: "sdk/index.ts" }).files;
  const artifact = npmPackage(files, METADATA);

  assert.equal(artifact.fileName, "acme-payments-1.2.3.tgz");
  assert.ok(artifact.contents.includes("package/src/client.js") && artifact.contents.includes("package/src/client.ts"));
  assert.deepEqual(artifact.missing, []);
  const app = join(root, "npm-app");
  const target = join(app, "node_modules", "@acme", "payments");
  mkdirSync(target, { recursive: true });
  writeFileSync(join(root, "p.tgz"), artifact.bytes);
  assert.equal(spawnSync("tar", ["-xzf", join(root, "p.tgz"), "-C", target, "--strip-components=1"], { encoding: "utf8" }).status, 0);
  const manifest = JSON.parse(readFileSync(join(target, "package.json"), "utf8")) as { exports: Record<string, unknown>; license: string };
  assert.deepEqual(manifest.exports["."], { types: "./src/index.ts", default: "./src/index.js" });
  assert.equal(manifest.license, "Apache-2.0");
  writeFileSync(
    join(app, "main.mjs"),
    'import { mockClient, examples } from "@acme/payments/testing";\nconst { client, mock } = mockClient();\nmock.countOrders.returns(3);\nconsole.log(String(await client.countOrders()));\n',
  );
  // Colour settings of the terminal running the tests must not change what the app prints.
  const run = spawnSync(process.execPath, [join(app, "main.mjs")], { cwd: app, encoding: "utf8", env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1" } });
  assert.equal(`${run.stdout}${run.stderr}`.trim(), "3");
});

test("the wheel installs with pip and imports", () => {
  const kit = { name: "python", version: "0.1.0", supports: ">=3.8", files: kitFiles(join(KITS, "python", "src", "sdkloom_runtime"), ".py") };
  const files = generatePython({ ir, middlewareSources, kit, packageName: "acme-payments", module: "acme_payments", version: "1.2.3", sdkloomVersion: "0.1.0", source: "sdk/index.ts" }).files;
  const artifact = pythonWheel(files, { name: "acme-payments", module: "acme_payments", version: "1.2.3", requiresPython: ">=3.8", generator: "sdkloom 0.1.0" }, METADATA);

  assert.equal(artifact.fileName, "acme_payments-1.2.3-py3-none-any.whl");
  assert.ok(artifact.contents.includes("acme_payments-1.2.3.dist-info/RECORD"));
  writeFileSync(join(root, artifact.fileName), artifact.bytes);
  const target = join(root, "site");
  const pip = spawnSync("python3", ["-m", "pip", "install", "--quiet", "--no-index", "--no-deps", "--disable-pip-version-check", "--target", target, join(root, artifact.fileName)], { encoding: "utf8" });
  assert.equal(pip.status, 0, pip.stderr);
  const check = spawnSync("python3", ["-I", "-c", `import sys; sys.path.insert(0, ${JSON.stringify(target)}); from acme_payments.testing import mock_client; c, m = mock_client(); m.count_orders.returns(3); print(c.count_orders())`], { encoding: "utf8" });
  assert.equal(`${check.stdout}${check.stderr}`.trim(), "3");
  const metadata = spawnSync("python3", ["-I", "-c", `import sys; sys.path.insert(0, ${JSON.stringify(target)}); from importlib.metadata import metadata; m = metadata("acme-payments"); print(m["Version"], m["License"], m["Requires-Python"])`], { encoding: "utf8" });
  assert.equal(metadata.stdout.trim(), "1.2.3 Apache-2.0 >=3.8");
});

test("the Maven bundle has every file Central needs, and its jar compiles a consumer", () => {
  const kit = { name: "java", version: "0.1.0", supports: ">=11", files: kitFiles(join(KITS, "java", "src", "dev", "sdkloom", "runtime"), ".java"), release: "11", transport: "JdkTransport" };
  const generated = generateJava({ ir, middlewareSources, kit, javaPackage: "com.acme.payments", groupId: "com.acme", artifactId: "payments", version: "1.2.3", sdkloomVersion: "0.1.0", source: "sdk/index.ts" }).files;
  const src = join(root, "java-src");
  writeTree(src, generated);
  const sourceRoot = join(src, "src", "main", "java");
  const sources = readdirSync(sourceRoot, { recursive: true }).filter((path) => path.endsWith(".java"));
  const classesDir = join(root, "classes");
  assert.equal(spawnSync("javac", ["--release", "11", "-d", classesDir, ...sources.map((path) => join(sourceRoot, path))], { encoding: "utf8" }).status, 0);
  const javadocDir = join(root, "javadoc");
  const javadoc = spawnSync("javadoc", ["-quiet", "-Xdoclint:none", "--release", "11", "-d", javadocDir, "-sourcepath", sourceRoot, "-subpackages", "com.acme.payments"], { encoding: "utf8" });
  assert.equal(javadoc.status, 0, javadoc.stderr);
  const read = (dir: string, filter: (path: string) => boolean): Map<string, Uint8Array> =>
    new Map(readdirSync(dir, { recursive: true }).filter(filter).map((path) => [path, readFileSync(join(dir, path))]));
  const artifact = mavenBundle(
    {
      groupId: "com.acme",
      artifactId: "payments",
      version: "1.2.3",
      javaPackage: "com.acme.payments",
      pom: generated.get("pom.xml") ?? "",
      classes: read(classesDir, (path) => path.endsWith(".class")),
      sources: new Map(sources.map((path) => [path, readFileSync(join(sourceRoot, path), "utf8")])),
      javadoc: read(javadocDir, (path) => /\.(html|css|js)$/.test(path)),
    },
    METADATA,
  );

  for (const file of ["payments-1.2.3.pom", "payments-1.2.3.jar", "payments-1.2.3-sources.jar", "payments-1.2.3-javadoc.jar"]) {
    for (const suffix of ["", ".md5", ".sha1"]) assert.ok(artifact.contents.includes(`com/acme/payments/1.2.3/${file}${suffix}`), `${file}${suffix}`);
  }
  assert.deepEqual(artifact.missing, ["signatures"]);
  writeFileSync(join(root, "bundle.zip"), artifact.bytes);
  const unpacked = join(root, "bundle");
  assert.equal(spawnSync("unzip", ["-q", join(root, "bundle.zip"), "-d", unpacked], { encoding: "utf8" }).status, 0);
  const jarPath = join(unpacked, "com", "acme", "payments", "1.2.3", "payments-1.2.3.jar");
  writeFileSync(join(root, "Main.java"), "public class Main { public static void main(String[] a) { var mock = com.acme.payments.testing.PaymentsMock.create(); mock.countOrders().returns(3); System.out.println(mock.client().countOrders()); } }");
  assert.equal(spawnSync("javac", ["--release", "11", "-cp", jarPath, "-d", join(root, "main"), join(root, "Main.java")], { encoding: "utf8" }).status, 0);
  const run = spawnSync("java", ["-cp", `${jarPath}:${join(root, "main")}`, "Main"], { encoding: "utf8" });
  assert.equal(`${run.stdout}${run.stderr}`.trim(), "3");
  const pom = readFileSync(join(unpacked, "com", "acme", "payments", "1.2.3", "payments-1.2.3.pom"), "utf8");
  assert.match(pom, /<licenses>[\s\S]*Apache-2\.0[\s\S]*<scm>/);
  assert.match(pom, /<license>\s*<name>Apache-2\.0<\/name>\s*<url>https:\/\/spdx\.org\/licenses\/Apache-2\.0\.html<\/url>/);
  assert.match(pom, /<developerConnection>scm:git:ssh:\/\/git@github\.com\/acme\/sdk\.git<\/developerConnection>/);
});

test("the pom names every license of an SPDX expression with a url and derives the developer connection", () => {
  const pom = publishablePom("    <packaging>jar</packaging>", "payments", { license: "MIT OR (Apache-2.0 WITH LLVM-exception)", repository: "https://git.example.com/acme/sdk.git/" });
  assert.match(pom, /<name>MIT<\/name>\s*<url>https:\/\/spdx\.org\/licenses\/MIT\.html<\/url>/);
  assert.match(pom, /<name>Apache-2\.0<\/name>\s*<url>https:\/\/spdx\.org\/licenses\/Apache-2\.0\.html<\/url>/);
  assert.match(pom, /<developerConnection>scm:git:ssh:\/\/git@git\.example\.com\/acme\/sdk\.git<\/developerConnection>/);
  assert.equal(licenseUrl("GPL-2.0+"), "https://spdx.org/licenses/GPL-2.0.html");
  assert.equal(developerConnection("git@example.com:acme/sdk.git"), "scm:git:git@example.com:acme/sdk.git");
  assert.doesNotMatch(publishablePom("    <packaging>jar</packaging>", "payments", {}), /<licenses>|<scm>/);
});

test("the nupkg carries the XML documentation next to the library, declared in its content types", () => {
  const input = { id: "Acme.Payments", version: "1.0.0", framework: "netstandard2.1", library: new Uint8Array([1, 2, 3]), readme: "# Acme" };
  const withDocs = nugetPackage({ ...input, documentation: new TextEncoder().encode("<doc />") }, METADATA);
  assert.ok(withDocs.contents.includes("lib/netstandard2.1/Acme.Payments.xml"));
  writeFileSync(join(root, "docs.nupkg"), withDocs.bytes);
  assert.match(spawnSync("unzip", ["-p", join(root, "docs.nupkg"), "\\[Content_Types\\].xml"], { encoding: "utf8" }).stdout, /Extension="xml"/);
  assert.ok(!nugetPackage(input, METADATA).contents.some((path) => path.endsWith(".xml") && path.startsWith("lib/")));
});

test("packages are deterministic and the SBOM lists zero dependencies", () => {
  const files = generateTypeScript({ ir, middlewareSources, kit: loadKit(), packageName: "@acme/payments", version: "1.2.3", sdkloomVersion: "0.1.0", source: "sdk/index.ts" }).files;
  assert.deepEqual(npmPackage(files, METADATA).bytes, npmPackage(files, METADATA).bytes);
  const sbom = JSON.parse(cycloneDx({ name: "@acme/payments", version: "1.2.3", purl: purl("typescript", "@acme/payments", "1.2.3"), license: "Apache-2.0", kit: { name: "typescript", version: "0.1.0" }, lockSha256: "abc", sdkloomVersion: "0.1.0" })) as {
    bomFormat: string; specVersion: string; components: unknown[]; metadata: { component: { purl: string } };
  };
  assert.equal(sbom.bomFormat, "CycloneDX");
  assert.deepEqual(sbom.components, []);
  assert.equal(sbom.metadata.component.purl, "pkg:npm/%40acme/payments@1.2.3");
  assert.equal(purl("java", "payments", "1.2.3", "com.acme"), "pkg:maven/com.acme/payments@1.2.3");
  assert.equal(purl("python", "Acme_Payments", "1.2.3"), "pkg:pypi/acme-payments@1.2.3");
});

test("a multi-line description cannot cut the wheel metadata short", () => {
  const files = new Map([["acme/__init__.py", ""], ["README.md", "# acme"]]);
  const artifact = pythonWheel(files, { name: "acme", module: "acme", version: "1.0.0", requiresPython: ">=3.8", generator: "sdkloom" }, { description: "Line one.\nLine two.", license: "MIT" });
  writeFileSync(join(root, artifact.fileName), artifact.bytes);
  const check = spawnSync("python3", ["-I", "-c", `import sys, zipfile, email; m = email.message_from_bytes(zipfile.ZipFile(sys.argv[1]).read("acme-1.0.0.dist-info/METADATA")); print(m["Summary"], "|", m["Requires-Python"], "|", m["License"])`, join(root, artifact.fileName)], { encoding: "utf8" });
  assert.equal(check.stdout.trim(), "Line one. Line two. | >=3.8 | MIT");
});

test("a wheel for Python 2.7 is tagged py2, so pip on 2.7 accepts it", () => {
  const artifact = pythonWheel(new Map([["acme_payments/__init__.py", ""]]), { name: "acme-payments-py27", module: "acme_payments", version: "1.2.3", requiresPython: ">=2.7, <3", generator: "sdkloom 0.1.0", pythonTag: "py2" }, METADATA);
  writeFileSync(join(root, artifact.fileName), artifact.bytes);
  const wheel = spawnSync("unzip", ["-p", join(root, artifact.fileName), "acme_payments_py27-1.2.3.dist-info/WHEEL"], { encoding: "utf8" });

  assert.equal(artifact.fileName, "acme_payments_py27-1.2.3-py2-none-any.whl");
  assert.match(wheel.stdout, /^Tag: py2-none-any$/m);
});
