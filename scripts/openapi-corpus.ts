// Imports every document of examples/openapi-corpus/specs, builds it for all six languages in memory and reports whether it
// is buildable, lossy or unsupported. Offline. With --check it also compares the result with examples/openapi-corpus/expected.json
// and fails when a document changed status (or crashed): npm run verify runs it that way.
//
//   node scripts/openapi-corpus.ts [--check] [--json] [<directory>]

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { compareWithManifest, renderCorpus, runCorpus } from "../packages/cli/src/openapi-corpus.ts";

const ROOT = join(import.meta.dirname, "..", "examples", "openapi-corpus");
const args = process.argv.slice(2);
const check = args.includes("--check");
const json = args.includes("--json");
const dir = args.find((arg) => !arg.startsWith("--")) ?? join(ROOT, "specs");

const report = await runCorpus(dir);
console.log(json ? JSON.stringify(report, null, 2) : renderCorpus(report));

if (check) {
  const manifest = JSON.parse(readFileSync(join(ROOT, "expected.json"), "utf8")) as Record<string, string>;
  const problems = compareWithManifest(report, manifest);
  problems.forEach((problem) => console.error(`✖ ${problem}`));
  if (problems.length > 0) process.exitCode = 1;
}
