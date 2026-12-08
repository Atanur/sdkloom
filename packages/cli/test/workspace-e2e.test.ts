// End to end: a workspace of three SDK projects built, tested, packaged and checked from the root with the real commands.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/run.ts";

// Projects live under <repo>/.tmp so that "@sdkloom/core" resolves through the workspace.
const REPO = join(import.meta.dirname, "..", "..", "..");
mkdirSync(join(REPO, ".tmp"), { recursive: true });
const root = mkdtempSync(join(REPO, ".tmp", "workspace-"));
after(() => rmSync(root, { recursive: true, force: true }));

interface Outcome {
  readonly code: number;
  readonly out: string[];
  readonly err: string[];
}

async function sdkloom(cwd: string, ...argv: string[]): Promise<Outcome> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, { cwd, out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out, err };
}

const at = (...path: string[]): string => join(root, ...path);
const SDKS = ["pets", "orders", "billing"] as const;

/** The SDK's own config says little: its name, version and source. The workspace supplies targets and release settings. */
function sdkConfig(name: string, version: string): string {
  return `import { defineConfig } from "@sdkloom/core";\n\nexport default defineConfig({ name: "${name}", version: "${version}", source: "sdk/index.ts", targets: {} });\n`;
}

before(async () => {
  writeFileSync(
    at("sdkloom.workspace.json"),
    JSON.stringify({
      defaults: { targets: { typescript: { package: "@acme/{name}" } }, publish: { license: "Apache-2.0", homepage: "https://acme.example", repository: "https://github.com/acme/sdks", authors: ["Acme"] } },
      sdks: {
        pets: { root: "sdks/pets" },
        orders: { root: "sdks/orders", targets: { typescript: { package: "@acme/orders-sdk" } }, publish: { license: "MIT" } },
        billing: { root: "sdks/billing" },
      },
    }),
  );
  for (const [index, name] of SDKS.entries()) {
    const dir = at("sdks", name);
    mkdirSync(dir, { recursive: true });
    assert.equal((await sdkloom(dir, "init", "--targets", "typescript")).code, 0);
    writeFileSync(join(dir, "sdkloom.config.ts"), sdkConfig(name, `${index + 1}.0.0`));
  }
});

function packageName(sdk: string): string {
  return (JSON.parse(readFileSync(at("sdks", sdk, "generated", "typescript", "package.json"), "utf8")) as { name: string }).name;
}

test("build from the workspace root builds every SDK, each with the defaults it inherits and the override it sets", async () => {
  const result = await sdkloom(root, "build");

  assert.equal(result.code, 0, result.err.join("\n"));
  assert.deepEqual(result.out.filter((line) => line.startsWith("[")), ["[pets] built generated/typescript (23 files)", "[orders] built generated/typescript (23 files)", "[billing] built generated/typescript (23 files)"]);
  assert.equal(result.out.at(-1), "workspace build passed: 3 SDKs");
  assert.equal(packageName("pets"), "@acme/pets");
  assert.equal(packageName("orders"), "@acme/orders-sdk");
  assert.equal(packageName("billing"), "@acme/billing");
});

test("an SDK built on its own reads the same configuration as the workspace run", async () => {
  const check = await sdkloom(at("sdks", "pets"), "build", "--check");
  const fromRoot = await sdkloom(root, "build", "--check");

  assert.equal(check.code, 0, check.err.join("\n"));
  assert.deepEqual(check.out, ["build is up to date"]);
  assert.equal(fromRoot.code, 0, fromRoot.err.join("\n"));
  assert.ok(fromRoot.out.includes("[orders] build is up to date"));
});

test("--sdk limits a command to the SDKs named", async () => {
  rmSync(at("sdks", "pets", "generated"), { recursive: true, force: true });
  rmSync(at("sdks", "billing", "generated"), { recursive: true, force: true });

  const result = await sdkloom(root, "build", "--sdk", "billing,orders");

  assert.equal(result.code, 0, result.err.join("\n"));
  assert.equal(result.out.at(-1), "workspace build passed: 2 SDKs");
  assert.ok(existsSync(at("sdks", "billing", "generated", "typescript")));
  assert.ok(!existsSync(at("sdks", "pets", "generated")), "pets was not selected");
  assert.equal((await sdkloom(root, "build", "--sdk", "pets")).code, 0);
});

test("an unknown SDK is a usage error that lists the SDKs there are", async () => {
  const result = await sdkloom(root, "build", "--sdk", "cart");

  assert.equal(result.code, 2);
  assert.equal(result.err[0], "--sdk cart is not an SDK of sdkloom.workspace.json; it has: pets, orders, billing");
});

test("a build that fails for one SDK still builds the others, and the report names the SDK", async () => {
  const source = at("sdks", "orders", "sdk", "index.ts");
  const original = readFileSync(source, "utf8");
  writeFileSync(source, "export default {};\n");
  rmSync(at("sdks", "billing", "generated"), { recursive: true, force: true });

  const result = await sdkloom(root, "build");
  writeFileSync(source, original);

  assert.equal(result.code, 1);
  assert.deepEqual(result.out.slice(-4), ["✓ pets", "✗ orders", "✓ billing", "workspace build failed: 1 of 3 SDKs (orders)"]);
  assert.ok(result.err.includes("[orders] sdk/index.ts must export default sdk(...)"), result.err.join("\n"));
  assert.ok(result.err.includes("build failed for orders (exit 1)"));
  assert.ok(existsSync(at("sdks", "billing", "generated", "typescript")), "billing was built after orders failed");
});

test("a config that is broken fails that SDK alone", async () => {
  const config = at("sdks", "pets", "sdkloom.config.ts");
  const original = readFileSync(config, "utf8");
  writeFileSync(config, "export default 42;\n");

  const result = await sdkloom(root, "build", "--check");
  writeFileSync(config, original);

  assert.equal(result.code, 1);
  assert.ok(result.err.includes("[pets] sdkloom.config.ts must export default defineConfig({ ... })"), result.err.join("\n"));
  assert.ok(result.out.includes("✓ orders") && result.out.includes("✓ billing"));
});

test("test runs every SDK's scenarios and tests; one failing SDK fails the run and names the target", async () => {
  const test = at("sdks", "orders", "tests", "pets.test.ts");
  const original = readFileSync(test, "utf8");

  const passing = await sdkloom(root, "test");
  writeFileSync(test, `import { test } from "node:test";\nimport assert from "node:assert/strict";\n\ntest("orders are never free", () => assert.equal(1, 2));\n`);
  const failing = await sdkloom(root, "test");
  writeFileSync(test, original);

  assert.equal(passing.code, 0, passing.err.join("\n"));
  assert.equal(passing.out.at(-1), "workspace test passed: 3 SDKs");
  assert.ok(passing.out.some((line) => line.startsWith("[billing] ") && line.includes("getPet")), "billing's scenario matrix is tagged");
  assert.equal(failing.code, 1);
  assert.deepEqual(failing.out.slice(-4), ["✓ pets", "✗ orders", "✓ billing", "workspace test failed: 1 of 3 SDKs (orders)"]);
  assert.ok(failing.err.some((line) => line.startsWith("[orders] ") && line.includes("typescript")), failing.err.join("\n"));
  assert.ok(failing.out.some((line) => line.startsWith("[billing] ")), "billing ran after orders failed");
});

test("publish --dry-run packages every SDK; without --yes every SDK is refused, each by name", async () => {
  const dry = await sdkloom(root, "publish", "--dry-run");
  const refused = await sdkloom(root, "publish", "--sdk", "pets,billing");

  assert.equal(dry.code, 0, dry.err.join("\n"));
  for (const sdk of SDKS) assert.ok(existsSync(at("sdks", sdk, "dist", "typescript", "bom.cdx.json")), sdk);
  assert.equal(dry.out.at(-1), "workspace publish passed: 3 SDKs");
  assert.equal(refused.code, 1);
  assert.ok(refused.err.some((line) => line.startsWith("[pets] publishing uploads to public registries")));
  assert.ok(refused.err.some((line) => line.startsWith("[billing] publishing uploads to public registries")));
  assert.ok(!refused.err.some((line) => line.startsWith("[orders]")), "orders was not selected");
});

test("diff --json prints one SDK's document: it needs --sdk, and then it prints nothing else", async () => {
  const many = await sdkloom(root, "diff", "--json");
  const baseline = at("sdks", "pets", "api.json");
  const one = await sdkloom(root, "diff", "--json", "--sdk", "pets", "--baseline", join("sdks", "pets", "api.json"));

  assert.equal(many.code, 2);
  assert.match(many.err[0] ?? "", /works on one SDK; pick it with --sdk <name> \(pets, orders, billing\)/);
  assert.ok(existsSync(baseline));
  assert.equal(one.code, 0, one.err.join("\n"));
  const report = JSON.parse(one.out.join("\n")) as { changes: unknown[] };
  assert.deepEqual(report.changes, []);
});

test("a gate policy named in the workspace defaults holds every SDK's verify to it", async () => {
  const manifest = at("sdkloom.workspace.json");
  const original = readFileSync(manifest, "utf8");
  writeFileSync(manifest, JSON.stringify({ ...(JSON.parse(original) as object), defaults: { ...((JSON.parse(original) as { defaults: object }).defaults), gate: "policy/org-gate.json" } }));

  const result = await sdkloom(root, "verify", "--sdk", "pets,billing");
  writeFileSync(manifest, original);

  assert.equal(result.code, 1);
  assert.ok(result.out.includes("[pets] ▶ test --gate"), result.out.join("\n"));
  assert.ok(result.err.some((line) => line.startsWith("[pets] release gate policy ") && line.endsWith("org-gate.json: file not found")), result.err.join("\n"));
  assert.ok(result.out.includes("✗ pets") && result.out.includes("✗ billing"));
});

test("a workspace run is limited to the five commands: others ignore a manifest", async () => {
  const result = await sdkloom(root, "doctor");

  assert.equal(result.err.some((line) => line.startsWith("[")), false);
  assert.ok(!result.out.some((line) => line.startsWith("▶")));
});

test("a TypeScript manifest written with defineWorkspace builds the same SDKs", async () => {
  const manifest = at("sdkloom.workspace.json");
  const original = readFileSync(manifest, "utf8");
  rmSync(manifest);
  writeFileSync(
    at("sdkloom.workspace.ts"),
    `import { defineWorkspace } from "@sdkloom/core";\n\nexport default defineWorkspace({\n  defaults: { targets: { typescript: { package: "@acme/{name}-ts" } } },\n  sdks: { pets: { root: "sdks/pets" } },\n});\n`,
  );

  const result = await sdkloom(root, "build");
  rmSync(at("sdkloom.workspace.ts"));
  writeFileSync(manifest, original);

  assert.equal(result.code, 0, result.err.join("\n"));
  assert.equal(result.out.at(-1), "workspace build passed: 1 SDK");
  assert.equal(packageName("pets"), "@acme/pets-ts");
});
