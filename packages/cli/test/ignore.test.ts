// .sdkloomignore: files of the author's own survive a build and are not drift; CRLF checkouts and a missing outDir.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, createFileTree, createLock } from "@sdkloom/codegen";
import { checkBuild, writeBuild, type BuildResult } from "../src/build.ts";
import { isIgnored, parseIgnore } from "../src/ignore.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const base = mkdtempSync(join(REPO, ".tmp", "ignore-"));
after(() => rmSync(base, { recursive: true, force: true }));

const matches = (patterns: string, path: string): boolean => isIgnored(parseIgnore(patterns), path);

test("patterns: names match at any depth, slashes anchor, ** crosses directories, ! takes a path back", () => {
  assert.equal(matches("custom.cs", "src/deep/custom.cs"), true);
  assert.equal(matches("custom.cs", "src/custom.csx"), false);
  assert.equal(matches("src/*.cs", "src/a.cs"), true);
  assert.equal(matches("src/*.cs", "src/deep/a.cs"), false);
  assert.equal(matches("/a.cs", "a.cs"), true);
  assert.equal(matches("/a.cs", "x/a.cs"), false);
  assert.equal(matches("custom/**", "custom/a/b.java"), true);
  assert.equal(matches("**/Extra?.java", "x/y/Extra1.java"), true);
  assert.equal(matches("hand/", "hand/a.ts"), true);
  assert.equal(matches("hand/", "hand"), false);
  assert.equal(matches("custom", "custom/inner/a.ts"), true);
  assert.equal(matches("a+b.ts", "a+b.ts"), true);
  assert.equal(matches("*.ts\n!keep.ts", "keep.ts"), false);
  assert.equal(matches("*.ts\n!keep.ts", "other.ts"), true);
  assert.equal(matches("# comment\n\n   \n!\n/", "comment"), false);
});

test("CRLF in the pattern file does not change a pattern", () => {
  assert.equal(matches("one.cs\r\ntwo.cs\r\n", "two.cs"), true);
});

let counter = 0;
interface Fixture {
  readonly root: string;
  readonly result: BuildResult;
}

/** A project whose typescript target is generated/ts with two files, and a lock that covers them. */
function fixture(files: readonly (readonly [string, string])[] = [["src/index.ts", "export const a = 1;\n"], ["src/models.ts", "export const m = 1;\n"]]): Fixture {
  const root = join(base, `p${counter++}`);
  mkdirSync(root, { recursive: true });
  const tree = createFileTree(files);
  const lockFile = createLock({ sdkloom: "0.0.0", profile: "typescript@test", ir: {}, kits: [], blocks: [], files: tree, trace: new Map() });
  const result = {
    ir: {},
    targets: [{ language: "typescript", name: "typescript", outDir: "generated/ts", files: tree, lockFile }],
    lock: canonicalJson({ targets: { typescript: lockFile } }),
    api: "{}\n",
  } as unknown as BuildResult;
  return { root, result };
}

const outFile = (root: string, path: string): string => join(root, "generated/ts", path);

test("a build keeps the files named in the project's .sdkloomignore, and replaces the rest", () => {
  const { root, result } = fixture();
  writeBuild(root, result);
  writeFileSync(join(root, ".sdkloomignore"), "generated/ts/custom/**\ngenerated/ts/src/models.ts\n");
  mkdirSync(outFile(root, "custom"), { recursive: true });
  writeFileSync(outFile(root, "custom/Extra.ts"), "mine");
  writeFileSync(outFile(root, "src/models.ts"), "edited by hand");
  writeFileSync(outFile(root, "src/index.ts"), "edited but not ignored");
  writeFileSync(outFile(root, "src/old.ts"), "stale generated file");

  writeBuild(root, result);

  assert.equal(readFileSync(outFile(root, "custom/Extra.ts"), "utf8"), "mine");
  assert.equal(readFileSync(outFile(root, "src/models.ts"), "utf8"), "edited by hand");
  assert.equal(readFileSync(outFile(root, "src/index.ts"), "utf8"), "export const a = 1;\n");
  assert.equal(existsSync(outFile(root, "src/old.ts")), false);
  assert.equal(existsSync(join(root, "generated/ts.sdkloom-staging")), false);
});

test("an .sdkloomignore inside the output directory is relative to it and is itself kept", () => {
  const { root, result } = fixture();
  writeBuild(root, result);
  writeFileSync(outFile(root, ".sdkloomignore"), "# mine\nextras/\r\n");
  mkdirSync(outFile(root, "extras"), { recursive: true });
  writeFileSync(outFile(root, "extras/Partial.ts"), "partial");

  writeBuild(root, result);

  assert.equal(readFileSync(outFile(root, "extras/Partial.ts"), "utf8"), "partial");
  assert.equal(readFileSync(outFile(root, ".sdkloomignore"), "utf8"), "# mine\nextras/\r\n");
});

test("a file that is not there yet is generated, and once it exists the author's copy wins", () => {
  const { root, result } = fixture();
  writeFileSync(join(root, ".sdkloomignore"), "generated/ts/src/index.ts\n");
  writeBuild(root, result);
  assert.equal(readFileSync(outFile(root, "src/index.ts"), "utf8"), "export const a = 1;\n");
  writeFileSync(outFile(root, "src/index.ts"), "customised");

  writeBuild(root, result);

  assert.equal(readFileSync(outFile(root, "src/index.ts"), "utf8"), "customised");
});

test("build --check ignores the author's files, in the root file and in the output directory's", () => {
  const { root, result } = fixture();
  writeBuild(root, result);
  assert.deepEqual(checkBuild(root, result), []);
  writeFileSync(outFile(root, "extra.ts"), "mine");
  assert.deepEqual(checkBuild(root, result), ["generated/ts: unexpected: extra.ts"]);

  writeFileSync(join(root, ".sdkloomignore"), "generated/ts/extra.ts\ngenerated/ts/src/models.ts\n");
  writeFileSync(outFile(root, "src/models.ts"), "edited");
  assert.deepEqual(checkBuild(root, result), []);

  writeFileSync(outFile(root, "src/index.ts"), "edited");
  assert.deepEqual(checkBuild(root, result), ["generated/ts: modified: src/index.ts"]);
});

test("build --check reads a checkout with CRLF line ends as LF", () => {
  const { root, result } = fixture();
  writeBuild(root, result);
  for (const file of ["src/index.ts", "src/models.ts"]) writeFileSync(outFile(root, file), readFileSync(outFile(root, file), "utf8").replace(/\n/g, "\r\n"));
  writeFileSync(join(root, "sdkloom.lock.json"), readFileSync(join(root, "sdkloom.lock.json"), "utf8").replace(/\n/g, "\r\n"));

  assert.deepEqual(checkBuild(root, result), []);
});

test("build --check names an output directory that is missing", () => {
  const { root, result } = fixture();
  writeBuild(root, result);
  rmSync(join(root, "generated"), { recursive: true, force: true });

  assert.deepEqual(checkBuild(root, result), ["generated/ts is missing; run sdkloom build"]);
});
