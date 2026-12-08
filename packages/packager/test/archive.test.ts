import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tarGz, zip } from "../src/index.ts";

const root = mkdtempSync(join(tmpdir(), "sdkloom-archive-"));
after(() => rmSync(root, { recursive: true, force: true }));

const text = (value: string): Uint8Array => new TextEncoder().encode(value);
const files = new Map<string, Uint8Array>([
  ["package/package.json", text('{"name":"x"}\n')],
  ["package/src/a-very-long-directory-name-that-goes-on-and-on/and-on-and-on/until-it-needs-the-ustar-prefix/index.js", text("export const ş = 1;\n")],
  ["package/empty.txt", new Uint8Array()],
]);

test("tar.gz archives are deterministic and readable by tar", () => {
  const archive = tarGz(files);
  assert.deepEqual(archive, tarGz(new Map([...files].reverse())));
  writeFileSync(join(root, "a.tgz"), archive);
  const list = spawnSync("tar", ["-tzf", join(root, "a.tgz")], { encoding: "utf8" });
  assert.equal(list.status, 0, list.stderr);
  assert.deepEqual(list.stdout.trim().split("\n").sort(), [...files.keys()].sort());
  const content = spawnSync("tar", ["-xzOf", join(root, "a.tgz"), "package/package.json"], { encoding: "utf8" });
  assert.equal(content.stdout, '{"name":"x"}\n');
});

test("tar.gz archives carry no operating system in the gzip header, so every OS builds the same bytes", () => {
  const archive = tarGz(files);
  assert.equal(archive[9], 0x00);
  // The archive is still valid gzip and tar after the header byte is zeroed.
  writeFileSync(join(root, "os.tgz"), archive);
  assert.equal(spawnSync("tar", ["-tzf", join(root, "os.tgz")], { encoding: "utf8" }).status, 0);
});

test("zip archives are deterministic and readable by Python's zipfile", () => {
  const archive = zip(files);
  assert.deepEqual(archive, zip(new Map([...files].reverse())));
  writeFileSync(join(root, "a.zip"), archive);
  const check = spawnSync("python3", ["-I", "-c", "import sys, zipfile; z = zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print('\\n'.join(sorted(z.namelist()))); print(z.read('package/package.json').decode())", join(root, "a.zip")], { encoding: "utf8" });
  assert.equal(check.status, 0, check.stderr);
  assert.equal(check.stdout, `${[...files.keys()].sort().join("\n")}\n{"name":"x"}\n\n`);
});

test("a name that does not fit a tar header fails clearly", () => {
  assert.throws(() => tarGz(new Map([[`${"x".repeat(160)}/${"y".repeat(101)}`, new Uint8Array()]])), /path is too long for a tar archive/);
});

test("archive entries cannot escape the directory they are extracted into", () => {
  for (const path of ["../evil", "package/../../evil", "/etc/passwd", "package/./x", "package\\evil", "", "package//x"]) {
    assert.throws(() => tarGz(new Map([[path, text("x")]])), /unsafe archive path/, path);
    assert.throws(() => zip(new Map([[path, text("x")]])), /unsafe archive path/, path);
  }
});
