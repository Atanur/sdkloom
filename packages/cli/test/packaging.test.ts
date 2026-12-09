// sign() runs gpg on files it writes into a workspace: the file names must stay inside it, and gpg must read the path as a path.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";

const root = mkdtempSync(join(tmpdir(), "sdkloom-packaging-"));
after(() => rmSync(root, { recursive: true, force: true }));

const log = join(root, "gpg-args.log");
const fakeGpg = join(root, "fake-gpg.mjs");
writeFileSync(
  fakeGpg,
  `#!/usr/bin/env node
import { appendFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
writeFileSync(args[args.indexOf("--output") + 1], "signature of " + args.at(-1));
`,
);
chmodSync(fakeGpg, 0o755);

const env = process.env as Record<string, string | undefined>;
// The gpg to run is read when the module loads.
env["SDKLOOM_GPG"] = fakeGpg;
const { sign } = await import("../src/packaging.ts");

const workspace = (name: string): string => {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  return dir;
};
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

test("no signing key means no signatures and no gpg run", () => {
  delete env["SDKLOOM_GPG_KEY"];
  assert.equal(sign(new Map([["a.jar", bytes("a")]]), workspace("nokey")), undefined);
  assert.equal(existsSync(log), false);
});

// The fake gpg is a shebang script, which Windows cannot spawn directly (EFTYPE); the argument order is not platform specific.
test("gpg gets the key as an option value and the file after `--`, so a path is never read as an option", { skip: sep === "\\" }, () => {
  env["SDKLOOM_GPG_KEY"] = "--not-an-option";
  const dir = workspace("sign");
  const signatures = sign(new Map([["-dash.jar", bytes("jar")]]), dir);

  assert.equal(signatures?.get("-dash.jar"), `signature of ${join(dir, "-dash.jar")}`);
  const calls = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line) as string[]);
  const args = calls.at(-1) ?? [];
  assert.equal(args[args.indexOf("--local-user") + 1], "--not-an-option");
  assert.deepEqual(args.slice(-2), ["--", join(dir, "-dash.jar")]);
});

test("a file name that leaves the workspace is refused before anything is written or signed", () => {
  env["SDKLOOM_GPG_KEY"] = "key";
  const dir = workspace("escape");
  const before = existsSync(log) ? readFileSync(log, "utf8") : "";
  for (const name of ["../evil.jar", "../../evil.jar", "/tmp/evil.jar", "", "a\0b.jar"]) {
    assert.throws(() => sign(new Map([[name, bytes("x")]]), dir), /signed file/, JSON.stringify(name));
  }
  assert.equal(existsSync(join(root, "evil.jar")), false);
  assert.equal(existsSync(log) ? readFileSync(log, "utf8") : "", before, "gpg was not run");
});
