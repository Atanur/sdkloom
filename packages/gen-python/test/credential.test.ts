// Credential config fields, per-operation skip and the atomic state calls, generated and run.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { extract, get, middleware, sdk, t } from "@sdkloom/core";
import { generatePython, type PythonInput } from "../src/index.ts";

const KIT_DIR = join(import.meta.dirname, "..", "..", "..", "kits", "python");
const root = mkdtempSync(join(tmpdir(), "sdkloom-py-credential-"));
after(() => rmSync(root, { recursive: true, force: true }));

const bearer = middleware("bearer", { auth: true, config: { token: t.credential({ doc: "Access token." }), region: t.optional(t.string()) } }, async (req, next, ctx) =>
  next(req.withHeader("authorization", `Bearer ${ctx.config.token}`)),
);

const lease = middleware("lease", {}, async (req, next, ctx) => {
  const won = ctx.state.setIfAbsent("lease", "mine", { ttlMs: 1000 });
  const response = await next(req.withHeader("x-lease", won ? "won" : "lost"));
  ctx.state.deleteIf("lease", "mine");
  return response;
});

const definition = sdk("Vaults", {
  servers: { production: "https://vaults.example.com" },
  use: [bearer, lease],
  operations: {
    getVault: get("/vaults/{id}", { path: { id: t.string() }, returns: t.string() }),
    health: get("/health", { returns: t.string(), skip: [bearer] }),
  },
});

function input(withCredential = true): PythonInput {
  const { ir, middlewareSources } = extract(definition);
  const plain = { ...ir, middlewares: ir.middlewares.map((entry) => ({ ...entry, config: entry.config.map(({ credential: _credential, ...field }) => field) })) };
  const manifest = JSON.parse(readFileSync(join(KIT_DIR, "kit.json"), "utf8")) as { name: string; version: string; supports: string };
  const files = readdirSync(join(KIT_DIR, "src", "sdkloom_runtime"))
    .filter((path) => path.endsWith(".py"))
    .sort()
    .map((path) => ({ path, text: readFileSync(join(KIT_DIR, "src", "sdkloom_runtime", path), "utf8") }));
  return {
    ir: withCredential ? ir : plain,
    kit: { name: manifest.name, version: manifest.version, supports: manifest.supports, files, syntax: "py3" },
    packageName: "vaults",
    module: "vaults",
    version: "1.0.0",
    sdkloomVersion: "0.1.0",
    source: "sdk/index.ts",
    middlewareSources,
    async: true,
  };
}

test("a credential option is text or a function; skip appears only where an operation has it", () => {
  const files = generatePython(input()).files;
  const client = files.get("vaults/client.py") ?? "";

  assert.match(client, /token: Union\[str, Callable\[\[\], str\]\],/);
  assert.match(client, /token: Union\[str, Callable\[\[\], Union\[str, Awaitable\[str\]\]\]\],/);
  assert.match(client, /entry\("bearer", _middleware\.bearer, \{"token": token, "region": region\}, \("token", \)\)/);
  assert.match(client, /entry\("lease", _middleware\.lease, \{\}\)/);
  assert.match(client, /skip=\("bearer", \),/);
  assert.equal((client.match(/skip=/g) ?? []).length, 1);
  assert.match(files.get("vaults/__init__.py") ?? "", /from \._runtime\.credentials import CredentialError/);
  assert.match(files.get("README.md") ?? "", /`token` can also be a function that returns the text/);
  assert.match(files.get("vaults/middleware.py") ?? "", /ctx\.state\.set_if_absent\("lease", "mine", ttl_ms=1000\)/);
  assert.match(files.get("vaults/middleware.py") ?? "", /ctx\.state\.delete_if\("lease", "mine"\)/);
});

test("an IR without credential fields or skip generates no credential code", () => {
  const files = generatePython(input(false)).files;
  const client = files.get("vaults/client.py") ?? "";

  assert.doesNotMatch(client, /Callable\[|Awaitable|credential/i);
  assert.match(client, /entry\("bearer", _middleware\.bearer, \{"token": token, "region": region\}\)/);
  assert.doesNotMatch(files.get("vaults/__init__.py") ?? "", /CredentialError/);
  assert.doesNotMatch(files.get("README.md") ?? "", /can also be a function/);
});

const CHECK = [
  "import asyncio, sys",
  `sys.path.insert(0, ${JSON.stringify(join(root, "run"))})`,
  "from vaults import AsyncVaultsClient, CredentialError, VaultsClient",
  "from vaults.testing import async_mock_client, mock_client",
  "",
  "tokens = iter(['one', 'two'])",
  "client, mock = mock_client(token=lambda: next(tokens))",
  "mock.get_vault.returns('v')",
  "mock.health.returns('ok')",
  "client.get_vault('1'); client.get_vault('2'); client.health()",
  "calls = mock.get_vault.calls",
  "assert [c.header('authorization') for c in calls] == ['Bearer one', 'Bearer two'], calls",
  "assert [c.header('x-lease') for c in calls] == ['won', 'won']",
  "assert mock.health.calls[0].header('authorization') is None and mock.health.calls[0].header('x-lease') == 'won'",
  "",
  "client, mock = mock_client(token='plain')",
  "mock.get_vault.returns('v')",
  "client.get_vault('1')",
  "assert mock.get_vault.calls[0].header('authorization') == 'Bearer plain'",
  "",
  "def broken():",
  "    raise ValueError('s3cret-value')",
  "client, mock = mock_client(token=broken)",
  "try:",
  "    client.get_vault('1')",
  "    raise SystemExit('expected CredentialError')",
  "except CredentialError as error:",
  "    assert 'token' in str(error) and 'bearer' in str(error) and 's3cret-value' not in str(error), str(error)",
  "",
  "async def main():",
  "    async def provider():",
  "        return 'async-token'",
  "    client, mock = async_mock_client(token=provider)",
  "    mock.get_vault.returns('v')",
  "    await client.get_vault('1')",
  "    assert mock.get_vault.calls[0].header('authorization') == 'Bearer async-token'",
  "asyncio.run(main())",
  "print('OK')",
].join("\n");

test("the generated client calls credential providers per request and skips middleware per operation", () => {
  const dir = join(root, "run");
  for (const [path, text] of generatePython(input()).files) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  writeFileSync(join(dir, "check.py"), CHECK);
  const result = spawnSync("python3", ["-I", join(dir, "check.py")], { encoding: "utf8", timeout: 60_000 });

  assert.equal(`${result.stdout}${result.stderr}`.trim(), "OK");
});
