import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { checksums, CHECKSUMS_FILE, pack } from "./pack-npm.ts";

const dirs: string[] = [];
after(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

test("checksums are in sha256sum format, sorted by name, one LF-ended line each", () => {
  const text = checksums(
    new Map([
      ["b.tgz", new TextEncoder().encode("b")],
      ["a.tgz", new TextEncoder().encode("a")],
    ]),
  );

  assert.equal(
    text,
    "ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb  a.tgz\n3e23e8160039594a33894f6564e1b1348bbd7a0088d42c4acb73eeaed59c009d  b.tgz\n",
  );
  assert.equal(checksums(new Map()), "");
});

test("pack writes the two packages first, and SHA256SUMS.txt that matches them, the same every time", () => {
  const first = mkdtempSync(join(tmpdir(), "sdkloom-pack-"));
  const second = mkdtempSync(join(tmpdir(), "sdkloom-pack-"));
  dirs.push(first, second);

  const written = pack(first);
  pack(second);

  assert.equal(written.length, 2);
  assert.match(basename(written[0] ?? ""), /^sdkloom-core-.+\.tgz$/);
  assert.match(basename(written[1] ?? ""), /^sdkloom-\d.+\.tgz$/);
  const sums = readFileSync(join(first, CHECKSUMS_FILE), "utf8");
  for (const path of written) {
    const hash = createHash("sha256").update(readFileSync(path)).digest("hex");
    assert.ok(sums.includes(`${hash}  ${basename(path)}\n`), `${basename(path)} is listed with its hash`);
  }
  assert.equal(sums, readFileSync(join(second, CHECKSUMS_FILE), "utf8"));
});
