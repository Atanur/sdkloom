// sdkloom publish --target and the publish ledger, against fake registries on localhost: nothing is uploaded unless every
// target is ready, a release that failed half-way is finished per target, and an existing version is never sent twice.

import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/run.ts";
import { readState } from "../src/publish-state.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const root = mkdtempSync(join(REPO, ".tmp", "publish-resume-"));
const env = process.env as Record<string, string | undefined>;
const saved = { ...env };
const statePath = join(root, "dist", "publish-state.json");

const TWO = '{ typescript: { package: "petstore-sdk" }, python: { package: "petstore-sdk" } }';
const METADATA = '{ license: "Apache-2.0", homepage: "https://example.com", repository: "https://github.com/example/petstore", authors: ["Example"] }';

interface Received {
  readonly registry: "npm" | "pypi";
  readonly method: string;
}

let received: Received[] = [];
/** The HTTP status each fake registry answers with; a test changes it to make a registry fail and recover. */
const status = { npm: 200, pypi: 200 };
let server: Server;
let base = "";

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

function count(registry: Received["registry"]): number {
  return received.filter((request) => request.registry === registry).length;
}

before(async () => {
  server = createServer((request, response) => {
    request.on("data", () => undefined);
    request.on("end", () => {
      const registry = (request.url ?? "").startsWith("/npm") ? "npm" : "pypi";
      received.push({ registry, method: request.method ?? "" });
      response.writeHead(status[registry], { "content-type": "application/json" });
      response.end(status[registry] === 200 ? "{}" : '{"error":"registry unavailable"}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === "object" && address !== null ? address.port : 0}`;
  assert.equal((await sdkloom("init")).code, 0);
});

afterEach(() => {
  received = [];
  status.npm = 200;
  status.pypi = 200;
  rmSync(statePath, { recursive: true, force: true });
  for (const key of Object.keys(env)) if (!(key in saved)) delete env[key];
  Object.assign(env, saved);
});

after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(root, { recursive: true, force: true });
});

/** Points publish at the fake registries and gives it every token, so only the test's own change can break a target. */
function configure(): void {
  setConfig(TWO, METADATA);
  Object.assign(env, { SDKLOOM_ALLOW_INSECURE_REGISTRY: "1", SDKLOOM_NPM_REGISTRY: `${base}/npm`, SDKLOOM_PYPI_URL: `${base}/pypi/`, NPM_TOKEN: "npm-secret", PYPI_TOKEN: "pypi-secret" });
}

test("preflight: one target that is not ready means no registry is contacted at all", async () => {
  configure();
  delete env["PYPI_TOKEN"];

  const result = await sdkloom("publish", "--yes");

  assert.equal(result.code, 1);
  assert.deepEqual(result.err, ["python: set PYPI_TOKEN", "nothing uploaded"]);
  assert.equal(received.length, 0);
  assert.equal(existsSync(statePath), false);
});

test("preflight covers metadata too: nothing is uploaded when a registry would refuse the package", async () => {
  configure();
  setConfig(TWO, "");

  const result = await sdkloom("publish", "--yes");

  assert.equal(result.code, 1);
  assert.ok(result.err.some((line) => line.startsWith("typescript: add publish.")), result.err.join("\n"));
  assert.equal(result.err.at(-1), "nothing uploaded");
  assert.equal(received.length, 0);
});

test("a publish that fails half-way is recorded and prints the exact command that finishes it", async () => {
  configure();
  status.pypi = 500;

  const result = await sdkloom("publish", "--yes");

  assert.equal(result.code, 1);
  assert.equal(count("npm"), 1);
  assert.equal(count("pypi"), 1);
  assert.ok(result.out.some((line) => line.startsWith("published petstore-sdk@0.1.0: ")), result.out.join("\n"));
  assert.ok(result.err.some((line) => line.startsWith("python: PyPI upload of petstore_sdk-0.1.0-py3-none-any.whl failed with HTTP 500")), result.err.join("\n"));
  assert.ok(result.err.some((line) => line.startsWith("partial release of 0.1.0: uploaded typescript; failed python")), result.err.join("\n"));
  assert.equal(result.err.at(-1), "registries never accept a version twice, so only the failed targets are retried; fix the cause, then run: sdkloom publish --yes --target python");
  const release = readState(statePath).releases["0.1.0"];
  assert.equal(release?.["typescript"]?.status, "published");
  assert.equal(release?.["typescript"]?.registry, `${base}/npm`);
  assert.match(release?.["typescript"]?.sha256 ?? "", /^[0-9a-f]{64}$/);
  assert.equal(release?.["python"]?.status, "failed");
  assert.match(release?.["python"]?.error ?? "", /HTTP 500/);
});

test("the printed command finishes the release without sending npm's version again", async () => {
  configure();
  status.pypi = 500;
  const first = await sdkloom("publish", "--yes");
  status.pypi = 200;
  const command = first.err.at(-1)?.split("then run: ")[1] ?? "";
  assert.equal(command, "sdkloom publish --yes --target python");

  const second = await sdkloom(...command.split(" ").slice(1));

  assert.equal(second.code, 0, second.err.join("\n"));
  assert.equal(count("npm"), 1, "npm must not be contacted again");
  assert.equal(count("pypi"), 2);
  const release = readState(statePath).releases["0.1.0"];
  assert.equal(release?.["typescript"]?.status, "published");
  assert.equal(release?.["python"]?.status, "published");
  assert.ok(second.out.includes("published petstore-sdk@0.1.0: https://pypi.org/project/petstore-sdk/0.1.0/"), second.out.join("\n"));
});

test("running the same command again skips what the ledger says is published, then has nothing left to do", async () => {
  configure();
  status.pypi = 500;
  await sdkloom("publish", "--yes");
  status.pypi = 200;

  const retry = await sdkloom("publish", "--yes");
  const finished = await sdkloom("publish", "--yes");

  assert.equal(retry.code, 0, retry.err.join("\n"));
  assert.ok(retry.out.includes(`typescript: already published petstore-sdk@0.1.0 to ${base}/npm; skipped`), retry.out.join("\n"));
  assert.equal(count("npm"), 1);
  assert.equal(count("pypi"), 2);
  assert.equal(finished.code, 0, finished.err.join("\n"));
  assert.ok(finished.out.includes("nothing to upload: 0.1.0 is already published to every selected registry"), finished.out.join("\n"));
  assert.equal(count("npm"), 1);
  assert.equal(count("pypi"), 2);
});

test("a skipped target needs no token: resuming only asks for the registries still to do", async () => {
  configure();
  status.pypi = 500;
  await sdkloom("publish", "--yes");
  status.pypi = 200;
  delete env["NPM_TOKEN"];

  const retry = await sdkloom("publish", "--yes");

  assert.equal(retry.code, 0, retry.err.join("\n"));
  assert.equal(count("npm"), 1);
});

test("a failed target does not stop the others: every registry gets its attempt", async () => {
  configure();
  status.npm = 500;

  const result = await sdkloom("publish", "--yes");

  assert.equal(result.code, 1);
  assert.equal(count("npm"), 1);
  assert.equal(count("pypi"), 1);
  assert.ok(result.err.some((line) => line.startsWith("partial release of 0.1.0: uploaded python; failed typescript")), result.err.join("\n"));
  assert.equal(result.err.at(-1), "registries never accept a version twice, so only the failed targets are retried; fix the cause, then run: sdkloom publish --yes --target typescript");
});

test("when every target fails the message says nothing was uploaded", async () => {
  configure();
  status.npm = 500;
  status.pypi = 500;

  const result = await sdkloom("publish", "--yes");

  assert.equal(result.code, 1);
  assert.ok(result.err.some((line) => line.startsWith("partial release of 0.1.0: nothing was uploaded in this run; failed typescript, python")), result.err.join("\n"));
  assert.equal(result.err.at(-1), "registries never accept a version twice, so only the failed targets are retried; fix the cause, then run: sdkloom publish --yes --target typescript --target python");
});

test("--target uploads only that language and asks only for its token", async () => {
  configure();
  delete env["PYPI_TOKEN"];

  const result = await sdkloom("publish", "--yes", "--target", "typescript");

  assert.equal(result.code, 0, result.err.join("\n"));
  assert.equal(count("npm"), 1);
  assert.equal(count("pypi"), 0);
  assert.deepEqual(Object.keys(readState(statePath).releases["0.1.0"] ?? {}), ["typescript"]);
});

test("--target can repeat or list several targets, and a target that was published once stays published", async () => {
  configure();
  const first = await sdkloom("publish", "--yes", "--target", "typescript", "--target", "python");
  received = [];
  const second = await sdkloom("publish", "--yes", "--target", "typescript,python");

  assert.equal(first.code, 0, first.err.join("\n"));
  assert.equal(second.code, 0, second.err.join("\n"));
  assert.equal(received.length, 0, "the second run must not contact either registry");
});

test("--target also limits packaging: --dry-run writes only the chosen target into dist/", async () => {
  configure();
  rmSync(join(root, "dist"), { recursive: true, force: true });

  const result = await sdkloom("publish", "--dry-run", "--target", "python");

  assert.equal(result.code, 0, result.err.join("\n"));
  assert.ok(existsSync(join(root, "dist", "python", "petstore_sdk-0.1.0-py3-none-any.whl")));
  assert.equal(existsSync(join(root, "dist", "typescript")), false);
  assert.equal(received.length, 0);
});

test("an unknown --target is refused with the targets there are, and nothing is uploaded", async () => {
  configure();

  const result = await sdkloom("publish", "--yes", "--target", "ruby");

  assert.equal(result.code, 1);
  assert.deepEqual(result.err, ["--target ruby is not a target of this project; it has: typescript, python"]);
  assert.equal(received.length, 0);
});

test("a language selects its variants, and a variant can be selected by its own name", async () => {
  setConfig('{ typescript: { package: "petstore-sdk" }, python: { package: "petstore-sdk", variants: { py27: {} } } }', METADATA);
  rmSync(join(root, "dist"), { recursive: true, force: true });

  const language = await sdkloom("publish", "--dry-run", "--target", "python");
  const dirsAfterLanguage = ["python", "python-py27", "typescript"].map((name) => existsSync(join(root, "dist", name)));
  rmSync(join(root, "dist"), { recursive: true, force: true });
  const variant = await sdkloom("publish", "--dry-run", "--target", "python-py27");
  const dirsAfterVariant = ["python", "python-py27", "typescript"].map((name) => existsSync(join(root, "dist", name)));

  assert.equal(language.code, 0, language.err.join("\n"));
  assert.deepEqual(dirsAfterLanguage, [true, true, false]);
  assert.equal(variant.code, 0, variant.err.join("\n"));
  assert.deepEqual(dirsAfterVariant, [false, true, false]);
});

test("a ledger entry for another registry does not count: the version is not on this one", async () => {
  configure();
  await sdkloom("publish", "--yes", "--target", "typescript");
  received = [];
  env["SDKLOOM_NPM_REGISTRY"] = `${base}/npm-mirror`;

  const result = await sdkloom("publish", "--yes", "--target", "typescript");

  assert.equal(result.code, 0, result.err.join("\n"));
  assert.equal(count("npm"), 1);
});

test("a new version starts a new release in the same ledger", async () => {
  configure();
  await sdkloom("publish", "--yes", "--target", "typescript");
  received = [];
  const path = join(root, "sdkloom.config.ts");
  writeFileSync(path, readFileSync(path, "utf8").replace(/version: "0\.1\.0"/, 'version: "0.2.0"'));

  const result = await sdkloom("publish", "--yes", "--target", "typescript");
  writeFileSync(path, readFileSync(path, "utf8").replace(/version: "0\.2\.0"/, 'version: "0.1.0"'));

  assert.equal(result.code, 0, result.err.join("\n"));
  assert.equal(count("npm"), 1);
  assert.deepEqual(Object.keys(readState(statePath).releases), ["0.1.0", "0.2.0"]);
});

test("a damaged ledger stops the publish before anything is uploaded", async () => {
  configure();
  mkdirSync(join(root, "dist"), { recursive: true });
  writeFileSync(statePath, "{oops");

  const result = await sdkloom("publish", "--yes");

  assert.equal(result.code, 1);
  assert.match(result.err.join("\n"), /publish-state\.json is not valid JSON/);
  assert.equal(received.length, 0);
});

test("--dry-run and a missing --yes never read or write the ledger", async () => {
  configure();

  const dry = await sdkloom("publish", "--dry-run");
  const unconfirmed = await sdkloom("publish");

  assert.equal(dry.code, 0, dry.err.join("\n"));
  assert.equal(unconfirmed.code, 1);
  assert.equal(existsSync(statePath), false);
  assert.equal(received.length, 0);
});
