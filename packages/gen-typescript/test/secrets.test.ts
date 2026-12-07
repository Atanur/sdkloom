// A generated TypeScript model, its middleware configuration and the requests a call records never show a secret to console.log.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { inspect } from "node:util";
import { pathToFileURL } from "node:url";
import { generateTypeScript } from "../src/index.ts";
import { loadKit } from "./fixture.ts";
import { SENTINEL, SENTINEL_LIST, SENTINEL_MAP, secretIr } from "./secret-fixture.ts";

const root = mkdtempSync(join(tmpdir(), "sdkloom-ts-secret-"));
after(() => rmSync(root, { recursive: true, force: true }));

const { ir, middlewareSources } = secretIr();
const output = generateTypeScript({ ir, middlewareSources, kit: loadKit(), packageName: "@acme/vaults", version: "1.0.0", sdkloomVersion: "0.1.0", source: "sdk/index.ts" });
for (const [path, text] of output.files) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}
test("the generated SDK with secrets type-checks with strict settings", () => {
  const repo = join(import.meta.dirname, "..", "..", "..");
  writeFileSync(
    join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        noEmit: true,
        target: "es2022",
        lib: ["es2022"],
        module: "nodenext",
        moduleResolution: "nodenext",
        types: [],
        allowImportingTsExtensions: true,
        erasableSyntaxOnly: true,
        verbatimModuleSyntax: true,
        exactOptionalPropertyTypes: true,
        noUncheckedIndexedAccess: true,
        noUnusedLocals: true,
        noImplicitReturns: true,
      },
      files: [join(repo, "types", "node.d.ts")],
      include: ["src/**/*.ts"],
    }),
  );
  const result = spawnSync(join(repo, "node_modules", ".bin", "tsc"), ["-p", join(root, "tsconfig.json")], { encoding: "utf8" });

  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
});

const sdk: any = await import(pathToFileURL(join(root, "src", "index.ts")).href);
const testing: any = await import(pathToFileURL(join(root, "src", "testing.ts")).href);

test("the decoder of a model with secrets hides them from console.log and keeps the data", async () => {
  const { client, mock } = testing.mockClient({ apiKey: SENTINEL });
  mock.getVault.returns({ label: "main", token: SENTINEL, backups: [SENTINEL_LIST], extra: { k: SENTINEL_MAP } });
  const vault = await client.getVault({ id: "1" });
  const text = inspect(vault, { depth: 6 });

  for (const secret of [SENTINEL, SENTINEL_LIST, SENTINEL_MAP]) assert.ok(!text.includes(secret), text);
  assert.ok(text.includes("[REDACTED]") && text.includes("main"), text);
  assert.equal(vault.token, SENTINEL);
  assert.deepEqual({ ...vault }, { label: "main", token: SENTINEL, backups: [SENTINEL_LIST], extra: { k: SENTINEL_MAP } });
});

test("the recorded request shows no credential and the call still sent it", async () => {
  const { client, mock } = testing.mockClient({ apiKey: SENTINEL });
  mock.getVault.returns({ label: "main", token: "t", backups: [] });
  await client.getVault({ id: "1" });
  const call = mock.getVault.calls[0];

  assert.equal(call.header("authorization"), `Bearer ${SENTINEL}`);
  assert.ok(!inspect(call).includes(SENTINEL) && inspect(call).includes("[REDACTED]"), inspect(call));
  assert.ok(!String(call).includes(SENTINEL));
});

test("an error from the SDK never shows the credentials of its request or response", async () => {
  const { client, mock } = testing.mockClient({ apiKey: SENTINEL });
  mock.getVault.fails(500, { message: "boom" });
  const error = await client.getVault({ id: "1" }).catch((caught: unknown) => caught);

  assert.ok(error instanceof sdk.ApiError);
  assert.ok(!inspect(error, { depth: 6 }).includes(SENTINEL));
  assert.ok(!String((error as Error).message).includes(SENTINEL));
});
