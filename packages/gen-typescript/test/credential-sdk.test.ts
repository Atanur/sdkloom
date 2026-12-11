// A generated SDK with a credential field, a public operation and the tls option: type-checks strictly and runs.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { extract, get, middleware, sdk, t } from "@sdkloom/core";
import { generateTypeScript } from "../src/index.ts";
import { input } from "./fixture.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
const root = mkdtempSync(join(tmpdir(), "sdkloom-ts-credential-"));
after(() => rmSync(root, { recursive: true, force: true }));

const bearer = middleware("bearer", { auth: true, config: { token: t.credential() } }, async (req, next, ctx) =>
  next(req.withHeader("authorization", `Bearer ${ctx.config.token}`)),
);
const { ir, middlewareSources } = extract(
  sdk("Vault", { servers: { prod: "https://api.test" }, use: [bearer], operations: { health: get("/health", { auth: [] }), me: get("/me") } }),
);
for (const [path, text] of generateTypeScript({ ...input(), ir, middlewareSources }).files) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}
writeFileSync(
  join(root, "usage.ts"),
  [
    'import { VaultClient } from "./src/index.ts";',
    'export const a = new VaultClient({ token: "static" });',
    'export const b = new VaultClient({ token: async () => "fresh", tls: { ca: "PEM", cert: "PEM", key: "PEM" } });',
    'export const c = new VaultClient({ token: () => "sync" });',
    "",
  ].join("\n"),
);

test("a generated SDK with a credential field type-checks with strict settings", () => {
  writeFileSync(
    join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true, noEmit: true, target: "es2022", lib: ["es2022"], module: "nodenext", moduleResolution: "nodenext", types: [],
        allowImportingTsExtensions: true, erasableSyntaxOnly: true, verbatimModuleSyntax: true, exactOptionalPropertyTypes: true,
        noUncheckedIndexedAccess: true, noUnusedLocals: true, noImplicitReturns: true,
      },
      files: [join(REPO, "types", "node.d.ts")],
      include: ["src/**/*.ts", "usage.ts"],
    }),
  );
  const result = spawnSync(join(REPO, "node_modules", ".bin", "tsc"), ["-p", join(root, "tsconfig.json")], { stdio: "inherit" });
  assert.equal(result.status, 0);
});

test("the provider runs before every authenticated request and a public operation sends no token", async () => {
  const generated: any = await import(pathToFileURL(join(root, "src", "index.ts")).href);
  let calls = 0;
  const seen: (string | undefined)[] = [];
  const client = new generated.VaultClient({
    token: async () => `t${++calls}`,
    transport: async (request: { header(name: string): string | undefined }) => {
      seen.push(request.header("authorization"));
      return new generated.HttpResponse(204, [], new Uint8Array());
    },
  });

  await client.me();
  await client.health();
  await client.me();
  assert.deepEqual(seen, ["Bearer t1", undefined, "Bearer t2"]);
  assert.equal(calls, 2);
});
