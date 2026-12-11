// sdkloom docs coverage and the agent guidance (docs: { agents: true }) on a fresh project.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { memberName, installCommand, packageGuide } from "../src/package-guide.ts";
import { docsReport } from "../src/docs-report.ts";
import { run } from "../src/run.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const root = mkdtempSync(join(REPO, ".tmp", "docs-"));
after(() => rmSync(root, { recursive: true, force: true }));

async function sdkloom(...argv: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, { cwd: root, out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out, err };
}

test("docs coverage reports doc comments, README guidance and examples per language, as text and JSON", async () => {
  assert.equal((await sdkloom("init", "--targets", "typescript,python")).code, 0);

  const text = await sdkloom("docs", "coverage");
  assert.equal(text.code, 0, text.err.join("\n"));
  assert.match(text.out[0] ?? "", /^Petstore \(api\): \d+% of the public API documented \(\d+\/\d+\)$/);
  assert.ok(text.out.some((line) => /^typescript: README ✓ install ✓ first call ✓ examples \d+ /.test(line)), text.out.join("\n"));
  assert.ok(text.out.some((line) => line.includes("no agent guidance; set docs: { agents: true }")));

  const json = await sdkloom("docs", "coverage", "--json");
  assert.equal(json.code, 0);
  const report = JSON.parse(json.out.join("\n")) as { command: string; ok: boolean; kind: string; targets: { language: string; readme: { present: boolean } }[]; coverage: { byKind: Record<string, unknown> } };
  assert.equal(report.command, "docs coverage");
  assert.equal(report.kind, "api");
  assert.deepEqual(report.targets.map((target) => target.language), ["typescript", "python"]);
  assert.ok(report.targets.every((target) => target.readme.present));
  assert.deepEqual(Object.keys(report.coverage.byKind), ["operation", "model", "field", "error", "logic", "webhook"]);
});

test("--min fails below the percent and refuses a value that is not one", async () => {
  const failing = await sdkloom("docs", "coverage", "--min", "100");
  const percent = Number(/(\d+)%/.exec(failing.out[0] ?? "")?.[1]);
  assert.equal(failing.code, percent < 100 ? 1 : 0);
  assert.equal((await sdkloom("docs", "coverage", "--min", "0")).code, 0);
  const bad = await sdkloom("docs", "coverage", "--min", "half");
  assert.equal(bad.code, 2);
  assert.match(bad.err.join("\n"), /--min must be a whole percent/);
  assert.equal((await sdkloom("docs")).code, 2);
});

test("docs.agents writes AGENTS.md and llms.txt into every package, locks them and keeps build --check green", async () => {
  const config = join(root, "sdkloom.config.ts");
  writeFileSync(config, readFileSync(config, "utf8").replace('source: "sdk/index.ts",', 'source: "sdk/index.ts",\n  docs: { agents: true },'));

  const built = await sdkloom("build");
  assert.equal(built.code, 0, built.err.join("\n"));
  const agents = readFileSync(join(root, "generated", "python", "AGENTS.md"), "utf8");
  assert.match(agents, /^# Petstore \(python\) — notes for coding agents/);
  assert.match(agents, /pip install petstore-sdk==0\.1\.0/);
  assert.ok(existsSync(join(root, "generated", "typescript", "llms.txt")));
  const lock = readFileSync(join(root, "sdkloom.lock.json"), "utf8");
  assert.match(lock, /"path":"AGENTS\.md"|"path": "AGENTS\.md"/);

  assert.equal((await sdkloom("build", "--check")).code, 0);
  writeFileSync(join(root, "generated", "python", "AGENTS.md"), "edited\n");
  const stale = await sdkloom("build", "--check");
  assert.equal(stale.code, 1);
  assert.match(stale.err.concat(stale.out).join("\n"), /modified: AGENTS\.md/);

  const json = JSON.parse((await sdkloom("docs", "coverage", "--json")).out.join("\n")) as { targets: { agentGuide: { agents: boolean; llms: boolean } }[] };
  assert.ok(json.targets.every((target) => target.agentGuide.agents && target.agentGuide.llms));
});

test("names and install commands follow each language", () => {
  assert.equal(memberName("typescript", "create_charge", "operation"), "createCharge");
  assert.equal(memberName("python", "createCharge", "operation"), "create_charge");
  assert.equal(memberName("go", "createCharge", "operation"), "CreateCharge");
  assert.equal(memberName("csharp", "createCharge", "operation"), "CreateChargeAsync");
  assert.equal(memberName("csharp", "feeCents", "logic"), "FeeCents");
  assert.equal(memberName("rust", "", "logic"), "");
  assert.equal(installCommand("go", "example.com/pets", "1.0.0"), "go get example.com/pets@v1.0.0");
  assert.equal(installCommand("rust", "pets", "1.0.0"), "cargo add pets@1.0.0");
  assert.equal(installCommand("csharp", "Acme.Pets", "1.0.0"), "dotnet add package Acme.Pets --version 1.0.0");
  assert.equal(installCommand("java", "com.acme:pets", "1.0.0"), "mvn dependency:get -Dartifact=com.acme:pets:1.0.0");
});

test("a logic-only definition reports as logic-only and examples cover its functions", () => {
  const ir = {
    irVersion: 0 as const,
    name: "fees",
    servers: [{ name: "production", url: "https://example.invalid" }],
    defaultServer: "production",
    use: [],
    middlewares: [],
    types: [],
    operations: [],
    logic: [{ name: "feeCents", input: [{ name: "amount", type: { kind: "primitive" as const, name: "int" as const }, optional: false, nullable: false }], returns: { kind: "primitive" as const, name: "int" as const }, doc: "The fee." }],
  };
  const readme = "# fees\n\n## Install\n\n```python\nfrom fees import fee_cents\nprint(fee_cents(amount=100))\n```\n";
  const report = docsReport(ir, [{ name: "python", language: "python", files: new Map([["README.md", readme]]) }]);
  assert.equal(report.kind, "logic-only");
  assert.equal(report.coverage.percent, 100);
  assert.deepEqual(report.targets[0]?.examplesCover.missing, []);
  assert.equal(packageGuide(ir, { language: "python", packageName: "fees" }, "0.1.0").logic[0]?.detail, "(amount: int) -> int");
});
