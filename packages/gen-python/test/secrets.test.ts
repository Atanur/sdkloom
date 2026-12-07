// A generated Python model never writes a secret value to its repr, and the vendored kit hides credentials in headers.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SENTINEL, SENTINEL_LIST, SENTINEL_MAP, secretIr } from "../../gen-typescript/test/secret-fixture.ts";
import { generatePython } from "../src/index.ts";

const KIT_DIR = join(import.meta.dirname, "..", "..", "..", "kits", "python");
const root = mkdtempSync(join(tmpdir(), "sdkloom-py-secret-"));
after(() => rmSync(root, { recursive: true, force: true }));

function generate(syntax: "py3" | "py27") {
  const { ir, middlewareSources } = secretIr();
  const manifest = JSON.parse(readFileSync(join(KIT_DIR, "kit.json"), "utf8")) as { name: string; version: string; supports: string };
  const files = readdirSync(join(KIT_DIR, "src", "sdkloom_runtime"))
    .filter((path) => path.endsWith(".py"))
    .sort()
    .map((path) => ({ path, text: readFileSync(join(KIT_DIR, "src", "sdkloom_runtime", path), "utf8") }));
  return generatePython({
    ir,
    kit: { name: manifest.name, version: manifest.version, supports: manifest.supports, files, syntax },
    packageName: "vaults",
    module: "vaults",
    version: "1.0.0",
    sdkloomVersion: "0.1.0",
    source: "sdk/index.ts",
    middlewareSources,
  });
}

test("a model with secrets writes a __repr__ that redacts them (py3) or lists them as _secret (py27 syntax)", () => {
  assert.match(generate("py3").files.get("vaults/models.py") ?? "", /def __repr__\(self\) -> str:\n\s+return redacted_repr\(self, \("label", "token", "backups", "extra",\), \("token", "backups", "extra",\)\)/);
  assert.match(generate("py27").files.get("vaults/models.py") ?? "", /_secret = \("token", "backups", "extra",\)/);
});

for (const syntax of ["py3", "py27"] as const) {
  test(`the generated ${syntax} model and its request never show a secret`, () => {
    const dir = join(root, syntax);
    for (const [path, text] of generate(syntax).files) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    const script = [
      "import sys",
      `sys.path.insert(0, ${JSON.stringify(dir)})`,
      "from vaults import Vault",
      "from vaults.testing import mock_client",
      `vault = Vault(label="main", token=${JSON.stringify(SENTINEL)}, backups=[${JSON.stringify(SENTINEL_LIST)}], extra={"k": ${JSON.stringify(SENTINEL_MAP)}})`,
      "for text in (repr(vault), str(vault), '%s' % (vault,), repr([vault])):",
      `    for secret in (${JSON.stringify(SENTINEL)}, ${JSON.stringify(SENTINEL_LIST)}, ${JSON.stringify(SENTINEL_MAP)}):`,
      "        assert secret not in text, text",
      "    assert '[REDACTED]' in text and 'main' in text, text",
      "assert vault.token == " + JSON.stringify(SENTINEL) + " and vault.to_json()['token'] == " + JSON.stringify(SENTINEL),
      "client, mock = mock_client(api_key=" + JSON.stringify(SENTINEL) + ")",
      "mock.get_vault.returns(vault)",
      "assert client.get_vault('1') == vault",
      "call = mock.get_vault.calls[0]",
      "assert call.header('authorization') == 'Bearer ' + " + JSON.stringify(SENTINEL),
      "assert " + JSON.stringify(SENTINEL) + " not in repr(call) and '[REDACTED]' in repr(call), repr(call)",
      "print('OK')",
    ].join("\n");
    writeFileSync(join(dir, "check.py"), script);
    const result = spawnSync("python3", ["-I", join(dir, "check.py")], { encoding: "utf8", timeout: 60_000 });

    assert.equal(`${result.stdout}${result.stderr}`.trim(), "OK");
  });
}
