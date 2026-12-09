// The quick checks for a pull request, run by CI on every pull request and by contributors before they push
// (`npm run check:pr`). They take a few minutes and need only Node.js and git:
//
//   1. code changes come with tests
//   2. typecheck
//   3. the unit tests that need no other toolchain
//
// The full gate, every language on every supported runtime, stays `npm run verify`, run before merging.
//
//   node scripts/check-pr.ts [--base origin/main]
//   SDKLOOM_NO_TESTS_NEEDED=1 skips step 1 (CI sets it for pull requests labelled no-tests-needed)

import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");

/** Source that changes behaviour. */
const CODE = [/^packages\/[^/]+\/src\//, /^packages\/cli\/recipes\//, /^kits\/[^/]+\/src\//, /^scripts\/(?!.*\.test\.ts$).+\.ts$/];
/** Where tests live: unit tests, kit tests, conformance cases, example scenarios and tests. */
const TESTS = [/^packages\/[^/]+\/test\//, /^kits\/[^/]+\/tests\//, /^scripts\/.+\.test\.ts$/, /^conformance\//, /^examples\/[^/]+\/(scenarios|tests)\//];

/** Test files that run other languages' toolchains; they run in `npm run verify`, not here. */
const TOOLCHAIN_CONTENT = /spawnSync|execFileSync|spawn\(|toolchain|python3|javac|cargo|dotnet|go build|runtimes/;
const TOOLCHAIN_FILES = new Set(["csharp", "go", "java", "python", "rust", "publish", "record", "transpiled-strict"].map((name) => `packages/cli/test/${name}.test.ts`));

export function isCode(path: string): boolean {
  return CODE.some((pattern) => pattern.test(path));
}

export function isTest(path: string): boolean {
  return TESTS.some((pattern) => pattern.test(path));
}

/** The code files changed without any test changing; empty when the change is fine. */
export function untested(changed: readonly string[]): readonly string[] {
  return changed.some(isTest) ? [] : changed.filter(isCode);
}

/** Test files that need nothing but Node.js, given each file's path and content. */
export function quickTests(files: readonly (readonly [string, string])[]): readonly string[] {
  return files.filter(([path, content]) => !TOOLCHAIN_FILES.has(path) && !TOOLCHAIN_CONTENT.test(content)).map(([path]) => path);
}

function testFiles(): readonly (readonly [string, string])[] {
  const dirs = [
    ...readdirSync(join(ROOT, "packages")).map((name) => `packages/${name}/test`),
    "kits/typescript/tests",
    "scripts",
  ];
  return dirs.flatMap((dir) => {
    let entries: string[];
    try {
      entries = readdirSync(join(ROOT, dir));
    } catch {
      return [];
    }
    return entries.filter((entry) => entry.endsWith(".test.ts")).map((entry) => [`${dir}/${entry}`, readFileSync(join(ROOT, dir, entry), "utf8")] as const);
  });
}

/**
 * The typecheck runs the compiler through Node.js itself. `npx` is `npx.cmd` on Windows, which spawnSync cannot start
 * without a shell, and the failure would only show as a silent non-zero status.
 */
export function typecheckCommand(root: string): readonly [string, readonly string[]] {
  return [process.execPath, [join(root, "node_modules", "typescript", "bin", "tsc"), "--noEmit", "-p", "tsconfig.json"]];
}

function run(label: string, command: string, args: readonly string[]): boolean {
  console.log(`\n▶ ${label}`);
  const result = spawnSync(command, args, { cwd: ROOT, stdio: "inherit" });
  if (result.error !== undefined) console.error(`could not run ${command}: ${result.error.message}`);
  return result.status === 0;
}

function changedFiles(base: string): readonly string[] | undefined {
  const result = spawnSync("git", ["diff", "--name-only", `${base}...HEAD`], { cwd: ROOT, encoding: "utf8" });
  if (result.status !== 0) return undefined;
  return result.stdout.split("\n").filter((line) => line !== "");
}

if (import.meta.main) {
  const at = process.argv.indexOf("--base");
  const base = at >= 0 ? (process.argv[at + 1] ?? "origin/main") : "origin/main";
  let ok = true;

  console.log(`▶ code changes come with tests (against ${base})`);
  const changed = changedFiles(base);
  if (process.env["SDKLOOM_NO_TESTS_NEEDED"] === "1") {
    console.log("skipped: the pull request is labelled no-tests-needed");
  } else if (changed === undefined) {
    console.error(`cannot diff against ${base}; fetch it first (git fetch origin main)`);
    ok = false;
  } else {
    const missing = untested(changed);
    if (missing.length > 0) {
      console.error("These files change behaviour, but no test changed:");
      missing.forEach((path) => console.error(`  ${path}`));
      console.error("Add or update a test (see CONTRIBUTING.md, \"Where tests go\"). If no test can apply, a maintainer can label the pull request no-tests-needed.");
      ok = false;
    } else {
      console.log(`ok (${changed.length} files changed)`);
    }
  }

  ok = run("typecheck", ...typecheckCommand(ROOT)) && ok;
  ok = run("unit tests (Node.js only)", process.execPath, ["--test", ...quickTests(testFiles())]) && ok;

  console.log(ok ? "\n✔ pull request checks passed (run npm run verify for every language)" : "\n✖ pull request checks failed");
  process.exitCode = ok ? 0 : 1;
}
