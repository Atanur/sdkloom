// Client settings read from standard input, in a child process (the way a shell pipes credentials in).

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = mkdtempSync(join(tmpdir(), "sdkloom-config-stdin-"));
after(() => rmSync(root, { recursive: true, force: true }));

const source = pathToFileURL(resolve(import.meta.dirname, "..", "src", "config-input.ts")).href;
const script = join(root, "read.mjs");
writeFileSync(
  script,
  `import { readConfig } from ${JSON.stringify(source)};
try {
  console.log(JSON.stringify(readConfig(process.cwd(), undefined, "-")));
} catch (error) {
  console.error(error.message);
  process.exit(3);
}
`,
);

const readStdin = (input: string): { status: number | null; stdout: string; stderr: string } => {
  const { SDKLOOM_CONFIG: _ignored, ...env } = process.env;
  const result = spawnSync(process.execPath, [script], { cwd: root, input, encoding: "utf8", env });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
};

test("--config-file - reads the settings from standard input", () => {
  const result = readStdin('{"apiKey":"sk_live_stdin"}');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { apiKey: "sk_live_stdin" });
});

test("settings on standard input that are not a JSON object are refused without being quoted", () => {
  for (const input of ["sk_live_stdin is not json", '["sk_live_stdin"]']) {
    const result = readStdin(input);
    assert.equal(result.status, 3);
    assert.match(result.stderr, /--config-file/);
    assert.ok(!result.stderr.includes("sk_live_stdin"), result.stderr);
  }
});
