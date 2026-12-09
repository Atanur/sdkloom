// sdkloom contract --openapi: the drift check between an OpenAPI document and the live API.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/run.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
// No sdkloom project here: the drift check needs only the document.
const root = mkdtempSync(join(REPO, ".tmp", "drift-"));
// The command builds its scratch project under the system temp directory; the tests point that inside the repository so
// @sdkloom/core resolves (the sdkloom executable registers a resolve hook for projects elsewhere) and so it can be inspected.
const scratch = mkdtempSync(join(REPO, ".tmp", "drift-tmp-"));
const TMP_VARS = ["TMPDIR", "TEMP", "TMP"] as const; // os.tmpdir() reads TMPDIR on POSIX and TEMP/TMP on Windows
const savedTmp = TMP_VARS.map((name) => process.env[name]);
TMP_VARS.forEach((name) => Object.assign(process.env, { [name]: scratch }));
after(() => {
  TMP_VARS.forEach((name, index) => {
    const saved = savedTmp[index];
    if (saved === undefined) Reflect.deleteProperty(process.env, name);
    else Object.assign(process.env, { [name]: saved });
  });
  [root, scratch].forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

async function sdkloom(...argv: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, { cwd: root, out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out, err };
}

const ok = (schema: unknown): unknown => ({ "200": { description: "ok", content: { "application/json": { schema } } } });
const SPEC = {
  openapi: "3.0.3",
  info: { title: "Zoo", version: "1.0.0" },
  servers: [{ url: "https://api.zoo.test" }],
  paths: {
    "/keepers": { get: { operationId: "listKeepers", tags: ["staff"], responses: ok({ type: "array", items: { $ref: "#/components/schemas/Keeper" } }) } },
    "/health": { get: { operationId: "checkHealth", tags: ["ops"], responses: ok({ type: "object", required: ["open"], properties: { open: { type: "boolean" } } }) } },
  },
  components: { schemas: { Keeper: { type: "object", required: ["name"], properties: { name: { type: "string" } } } } },
};
writeFileSync(join(root, "zoo.json"), JSON.stringify(SPEC));

/** A live API answering `answers` by path; it records the paths it was asked for. */
async function live(answers: Record<string, unknown>): Promise<{ readonly base: string; readonly seen: string[]; readonly close: () => Promise<void> }> {
  const seen: string[] = [];
  const server = createServer((request, response) => {
    seen.push(request.url ?? "");
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(answers[request.url ?? ""] ?? {}));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const base = `http://127.0.0.1:${typeof address === "object" && address !== null ? address.port : 0}`;
  return { base, seen, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

test("an API that still matches the document passes the drift check, without touching the current directory", async () => {
  const api = await live({ "/keepers": [{ name: "Ada" }], "/health": { open: true } });
  try {
    const result = await sdkloom("contract", "--openapi", "zoo.json", "--base-url", api.base);

    assert.equal(result.code, 0, `${result.out.join("\n")}\n${result.err.join("\n")}`);
    assert.equal(result.out[0], "drift check: zoo.json against the live API");
    assert.deepEqual(result.out.slice(1, 3), ["✓ listKeepers", "✓ checkHealth"]);
    assert.equal(result.out.at(-2), "contract: 2 match, 0 differ, 0 failed, 0 skipped");
    assert.deepEqual([...api.seen].sort(), ["/health", "/keepers"]);
    assert.ok(readdirSync(root).every((entry) => !["generated", "sdk", "sdkloom.config.ts"].includes(entry)), "no project files or generated SDK were left behind");
    assert.deepEqual(readdirSync(scratch), [], "the scratch project was removed");
  } finally {
    await api.close();
  }
});

test("drift is detected: a field the document lacks, a changed type, a missing required field", async () => {
  const api = await live({ "/keepers": [{ name: "Ada", shift: "night" }], "/health": { open: "yes" } });
  try {
    const result = await sdkloom("contract", "--openapi", "zoo.json", "--base-url", api.base);

    assert.equal(result.code, 1);
    assert.equal(result.out[1], "✗ listKeepers: the API also sends $[].shift (not in the OpenAPI document)");
    assert.match(result.out[2] ?? "", /^✗ checkHealth: the answer does not match the definition: \$\.open/);
    assert.equal(result.out.at(-2), "contract: 0 match, 2 differ, 0 failed, 0 skipped");
  } finally {
    await api.close();
  }
  const missing = await live({ "/keepers": [{}], "/health": { open: true } });
  try {
    const result = await sdkloom("contract", "--openapi", "zoo.json", "--base-url", missing.base);
    assert.equal(result.code, 1);
    assert.match(result.out.join("\n"), /✗ listKeepers: the answer does not match the definition: \$\[0\]\.name/);
  } finally {
    await missing.close();
  }
});

test("--json prints the drift as data", async () => {
  const api = await live({ "/keepers": [{ name: "Ada", shift: "night" }], "/health": { open: true } });
  try {
    const result = await sdkloom("contract", "--openapi", "zoo.json", "--base-url", api.base, "--json");

    assert.equal(result.code, 1);
    assert.equal(result.out.length, 1);
    const report = JSON.parse(result.out[0] ?? "") as { schemaVersion: number; source: string; drift: number; ok: boolean; results: { operation: string; status: string; message?: string }[] };
    assert.equal(report.schemaVersion, 1);
    assert.equal(report.source, "zoo.json");
    assert.equal(report.drift, 1);
    assert.equal(report.ok, false);
    assert.deepEqual(
      report.results.map((entry) => [entry.operation, entry.status]),
      [
        ["listKeepers", "differs"],
        ["checkHealth", "ok"],
      ],
    );
    assert.match(report.results[0]?.message ?? "", /\$\[\]\.shift/);
  } finally {
    await api.close();
  }
});

test("the overlay and the subset apply to the drift check: renamed operations, excluded ones are not called", async () => {
  const api = await live({ "/keepers": [{ name: "Ada" }], "/health": { open: true } });
  writeFileSync(join(root, "overlay.json"), JSON.stringify({ operations: { listKeepers: { name: "keepers" }, checkHealth: { exclude: true } } }));
  try {
    const overlaid = await sdkloom("contract", "--openapi", "zoo.json", "--overlay", "overlay.json", "--base-url", api.base);
    assert.equal(overlaid.code, 0, overlaid.err.join("\n"));
    assert.deepEqual(overlaid.out.slice(1, 2), ["✓ keepers"]);
    assert.deepEqual(api.seen, ["/keepers"]);

    api.seen.length = 0;
    const subset = await sdkloom("contract", "--openapi", "zoo.json", "--tags", "ops", "--base-url", api.base);
    assert.equal(subset.code, 0, subset.err.join("\n"));
    assert.deepEqual(api.seen, ["/health"]);
  } finally {
    await api.close();
  }
});

test("a document that cannot be imported, or flags without --openapi, are clear errors", async () => {
  writeFileSync(join(root, "broken.json"), "{ nope");
  const base = "http://127.0.0.1:1";

  const broken = await sdkloom("contract", "--openapi", "broken.json", "--base-url", base);
  assert.equal(broken.code, 1);
  assert.match(broken.err.join("\n"), /could not read broken\.json as JSON/);

  const nothing = await sdkloom("contract", "--openapi", "zoo.json", "--tags", "zebras", "--base-url", base);
  assert.equal(nothing.code, 1);
  assert.match(nothing.err.join("\n"), /the selection matches no operation for: tag zebras/);

  const orphan = await sdkloom("contract", "--tags", "ops", "--base-url", base);
  assert.equal(orphan.code, 1);
  assert.match(orphan.err.join("\n"), /--overlay, --tags, --operations and --models select what to check in an OpenAPI document; pass --openapi <file> with them/);

  const noBase = await sdkloom("contract", "--openapi", "zoo.json");
  assert.equal(noBase.code, 1);
  assert.match(noBase.err.join("\n"), /name the API to check/);
  assert.equal(existsSync(join(root, "generated")), false);
});

test("--json agrees with the exit status: a --strict run with a skipped operation is not ok", async () => {
  const spec = {
    ...SPEC,
    paths: {
      ...SPEC.paths,
      "/keepers/{id}": { get: { operationId: "getKeeper", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: ok({ $ref: "#/components/schemas/Keeper" }) } },
    },
  };
  writeFileSync(join(root, "zoo-id.json"), JSON.stringify(spec));
  const api = await live({ "/keepers": [{ name: "Ada" }], "/health": { open: true } });
  try {
    const lenient = await sdkloom("contract", "--openapi", "zoo-id.json", "--base-url", api.base, "--json");
    assert.equal(lenient.code, 0);
    assert.deepEqual([(JSON.parse(lenient.out[0] ?? "") as { ok: boolean }).ok, (JSON.parse(lenient.out[0] ?? "") as { skipped: number }).skipped], [true, 1]);

    const strict = await sdkloom("contract", "--openapi", "zoo-id.json", "--base-url", api.base, "--json", "--strict");
    assert.equal(strict.code, 1);
    const report = JSON.parse(strict.out[0] ?? "") as { ok: boolean; skipped: number; drift: number; error?: string };
    assert.deepEqual([report.ok, report.skipped, report.drift], [false, 1, 0]);
    assert.match(report.error ?? "", /--strict: 1 read operation was not checked: getKeeper/);
  } finally {
    await api.close();
  }
});
