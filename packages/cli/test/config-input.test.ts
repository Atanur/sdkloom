import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readConfig } from "../src/config-input.ts";

const root = mkdtempSync(join(tmpdir(), "sdkloom-config-"));
after(() => rmSync(root, { recursive: true, force: true }));

const env = process.env as unknown as Record<string, string | undefined>;


test("readConfig reads a file, keeps the text out of errors, and refuses two sources", () => {
  writeFileSync(join(root, "config.json"), '{"apiKey":"sk_live_secret"}');
  assert.deepEqual(readConfig(root, undefined, "config.json"), { apiKey: "sk_live_secret" });
  assert.deepEqual(readConfig(root, '{"apiKey":"inline"}', undefined), { apiKey: "inline" });
  assert.throws(() => readConfig(root, "{}", "config.json"), /not both/);
  writeFileSync(join(root, "broken.json"), "sk_live_secret is not json");
  assert.throws(() => readConfig(root, undefined, "broken.json"), (error: unknown) => error instanceof Error && !error.message.includes("sk_live_secret"));
});

test("readConfig uses SDKLOOM_CONFIG when no flag is given", () => {
  const saved = env["SDKLOOM_CONFIG"];
  env["SDKLOOM_CONFIG"] = '{"apiKey":"env"}';
  try {
    assert.deepEqual(readConfig(root, undefined, undefined), { apiKey: "env" });
  } finally {
    if (saved === undefined) delete env["SDKLOOM_CONFIG"];
    else env["SDKLOOM_CONFIG"] = saved;
  }
});

test("readConfig says which source is wrong and never quotes the text, and a missing file is a clear error", () => {
  assert.throws(() => readConfig(root, "sk_live_inline", undefined), (error: unknown) => error instanceof Error && /^--config is not valid JSON$/.test(error.message));
  assert.throws(() => readConfig(root, "[1]", undefined), /--config must be a JSON object/);
  assert.throws(() => readConfig(root, undefined, "missing.json"), /--config-file: cannot read missing\.json/);
  const saved = env["SDKLOOM_CONFIG"];
  env["SDKLOOM_CONFIG"] = "sk_live_env";
  try {
    assert.throws(() => readConfig(root, undefined, undefined), (error: unknown) => error instanceof Error && /^SDKLOOM_CONFIG is not valid JSON$/.test(error.message));
    assert.deepEqual(readConfig(root, '{"apiKey":"flag"}', undefined), { apiKey: "flag" }, "a flag wins over the environment");
  } finally {
    if (saved === undefined) delete env["SDKLOOM_CONFIG"];
    else env["SDKLOOM_CONFIG"] = saved;
  }
  assert.deepEqual(readConfig(root, undefined, undefined), saved === undefined ? {} : readConfig(root, undefined, undefined));
});
