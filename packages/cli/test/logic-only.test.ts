// Logic-only packages: sdkloom init --logic-only, and building pure functions and models with no HTTP operations in
// every language (generation only; the languages' toolchains are not needed).

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildInMemory } from "../src/build.ts";
import { loadProject } from "../src/project.ts";
import { run } from "../src/run.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const root = mkdtempSync(join(REPO, ".tmp", "logic-only-"));
after(() => rmSync(root, { recursive: true, force: true }));

async function sdkloom(...argv: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, { cwd: root, out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out, err };
}

test("init --logic-only writes a package of functions and models with a logic scenario", async () => {
  const result = await sdkloom("init", "--logic-only");
  assert.equal(result.code, 0, result.err.join("\n"));
  assert.match(result.out[0] ?? "", /logic-only package project/);
  assert.deepEqual(result.out.slice(1, 5), ["  .gitignore", "  sdkloom.config.ts", "  sdk/index.ts", "  scenarios/0001-fee.json"]);
  assert.match(readFileSync(join(root, "sdk", "index.ts"), "utf8"), /operations: \{\},/);
});

test("init --logic-only refuses --targets, which it does not combine", async () => {
  const other = mkdtempSync(join(REPO, ".tmp", "logic-only-targets-"));
  try {
    const code = await run(["init", "--logic-only", "--targets", "python"], { cwd: other, out: () => undefined, err: () => undefined });
    assert.equal(code, 2);
  } finally {
    rmSync(other, { recursive: true, force: true });
  }
});

test("a logic-only package builds in all six languages, reports its kind and passes build --check", async () => {
  const config = join(root, "sdkloom.config.ts");
  writeFileSync(
    config,
    readFileSync(config, "utf8").replace(
      'targets: { typescript: { package: "pricing-logic" } },',
      'targets: { typescript: { package: "pricing-logic" }, python: { package: "pricing-logic" }, java: { package: "com.example.pricing" }, go: { module: "example.com/pricing" }, rust: { crate: "pricing-logic" }, csharp: { package: "Example.Pricing" } },\n  docs: { agents: true },',
    ),
  );
  const project = await loadProject(root);
  const result = buildInMemory(project);
  assert.deepEqual(result.ir.operations, []);
  assert.deepEqual(result.ir.logic?.map((fn) => fn.name), ["feeCents", "formatCents"]);
  assert.deepEqual(result.ir.types.map((type) => type.name), ["Price"]);
  assert.deepEqual(result.targets.map((target) => target.language), ["typescript", "python", "java", "go", "rust", "csharp"]);
  for (const target of result.targets) {
    const agents = target.files.get("AGENTS.md") ?? "";
    assert.match(agents, /a logic package: pure functions and models, no HTTP calls/, target.name);
    assert.match(agents, /## Logic functions/, target.name);
  }

  assert.equal((await sdkloom("build")).code, 0);
  assert.equal((await sdkloom("build", "--check")).code, 0);
  const report = JSON.parse((await sdkloom("docs", "coverage", "--json")).out.join("\n")) as { kind: string; coverage: { byKind: { logic: { total: number; documented: number } } } };
  assert.equal(report.kind, "logic-only");
  assert.deepEqual(report.coverage.byKind.logic, { total: 2, documented: 2 });
});
