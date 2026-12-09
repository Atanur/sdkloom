// The workspace manifest: validation, merging of organization defaults, and how a project reads its workspace's settings.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { loadConfig, loadProject, releaseTags } from "../src/project.ts";
import { layersOf, loadWorkspace, membershipOf, mergeSettings, parseWorkspace, WorkspaceError } from "../src/workspace.ts";

const base = mkdtempSync(join(tmpdir(), "sdkloom-workspace-"));
after(() => rmSync(base, { recursive: true, force: true }));

let counter = 0;
function files(entries: Record<string, string>): string {
  counter += 1;
  const root = join(base, `case-${counter}`);
  for (const [path, text] of Object.entries(entries)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const config = (fields: Record<string, unknown>): string => `export default ${JSON.stringify(fields)};\n`;
const MANIFEST = { sdks: { pets: { root: "sdks/pets" }, orders: { root: "sdks/orders" } } };

function parse(value: unknown): ReturnType<typeof parseWorkspace> {
  return parseWorkspace(value, "/ws", "sdkloom.workspace.json");
}

test("a manifest lists SDKs in order with their absolute directories and own settings", () => {
  const workspace = parse({ defaults: { tests: "spec" }, sdks: { pets: { root: "sdks/pets", version: "2.0.0" }, orders: { root: "sdks/orders" } } });

  assert.deepEqual(workspace.members.map((member) => member.name), ["pets", "orders"]);
  assert.equal(workspace.members[0]?.root, resolve("/ws", "sdks", "pets"));
  assert.deepEqual(workspace.members[0]?.overrides, { version: "2.0.0" });
  assert.deepEqual(workspace.defaults, { tests: "spec" });
});

const INVALID: readonly (readonly [string, unknown, RegExp])[] = [
  ["not an object", [], /must be a JSON object/],
  ["unknown top-level key", { sdks: MANIFEST.sdks, defualts: {} }, /unknown key "defualts"/],
  ["no SDKs", { sdks: {} }, /must list at least one SDK/],
  ["missing sdks", {}, /must list at least one SDK/],
  ["bad SDK name", { sdks: { "-x": { root: "x" } } }, /SDK name "-x"/],
  ["SDK entry that is not an object", { sdks: { pets: "sdks/pets" } }, /sdks\.pets must be an object/],
  ["missing root", { sdks: { pets: {} } }, /sdks\.pets\.root must be the SDK's directory/],
  ["root outside the workspace", { sdks: { pets: { root: "../pets" } } }, /sdks\.pets\.root escapes/],
  ["absolute root", { sdks: { pets: { root: "/tmp/pets" } } }, /sdks\.pets\.root escapes/],
  ["the workspace directory itself", { sdks: { pets: { root: "." } } }, /sdks\.pets\.root escapes/],
  ["same directory twice", { sdks: { a: { root: "sdks/x" }, b: { root: "sdks/x" } } }, /SDKs a and b share the directory sdks\/x/],
  ["nested directories", { sdks: { a: { root: "sdks" }, b: { root: "sdks/b" } } }, /SDKs a and b share the directory tree/],
  ["unknown setting", { sdks: { pets: { root: "p", sorce: "x" } } }, /unknown setting "sorce"/],
  ["unknown default", { defaults: { version: "1.0.0" }, sdks: MANIFEST.sdks }, /defaults has an unknown setting "version"/],
  ["non-string source", { defaults: { source: 3 }, sdks: MANIFEST.sdks }, /defaults\.source must be a non-empty string/],
  ["unknown language", { defaults: { targets: { cobol: {} } }, sdks: MANIFEST.sdks }, /targets\.cobol is not a language/],
  ["target that is not an object", { defaults: { targets: { python: "x" } }, sdks: MANIFEST.sdks }, /targets\.python must be an object, or null/],
  ["publish that is not an object", { sdks: { pets: { root: "p", publish: "MIT" } } }, /sdks\.pets\.publish must be an object/],
];
for (const [name, value, message] of INVALID) {
  test(`a manifest is refused: ${name}`, () => {
    assert.throws(() => parse(value), (error: unknown) => error instanceof WorkspaceError && message.test(error.message) && error.message.startsWith("sdkloom.workspace.json"));
  });
}

test("merging: objects merge, scalars and arrays replace, null removes", () => {
  const merged = mergeSettings(
    { gate: "a.json", targets: { typescript: { package: "x", outDir: "out" }, python: { package: "y" } }, publish: { authors: ["A"], license: "MIT" } },
    { gate: "b.json", targets: { typescript: { package: "z" }, python: null }, publish: { authors: ["B", "C"] } },
  );

  assert.deepEqual(merged, { gate: "b.json", targets: { typescript: { package: "z", outDir: "out" } }, publish: { authors: ["B", "C"], license: "MIT" } });
});

test("merging does not change its inputs and drops nulls from a layer with nothing below it", () => {
  const lower = { targets: { go: { module: "m" } } };
  const merged = mergeSettings(lower, { targets: { go: { package: "p" }, rust: { crate: null } } });

  assert.deepEqual(lower, { targets: { go: { module: "m" } } });
  assert.deepEqual(merged, { targets: { go: { module: "m", package: "p" }, rust: {} } });
});

test("layers: {name} names each SDK in the defaults, and a gate path is rebased onto the SDK", () => {
  const workspace = parse({ defaults: { targets: { typescript: { package: "@acme/{name}-sdk" } }, gate: "policy/gate.json" }, sdks: { pets: { root: "sdks/pets" }, orders: { root: "sdks/deep/orders", gate: "other.json" } } });
  const [pets, orders] = workspace.members;

  assert.deepEqual(layersOf(workspace, pets!), [{ targets: { typescript: { package: "@acme/pets-sdk" } }, gate: "../../policy/gate.json" }, {}]);
  assert.deepEqual(layersOf(workspace, orders!), [{ targets: { typescript: { package: "@acme/orders-sdk" } }, gate: "../../../policy/gate.json" }, { gate: "../../../other.json" }]);
});

test("loadWorkspace reads JSON and TypeScript manifests, and says when there is none", async () => {
  const json = files({ "sdkloom.workspace.json": JSON.stringify(MANIFEST) });
  const ts = files({ "sdkloom.workspace.ts": `export default ${JSON.stringify(MANIFEST)};\n` });

  assert.equal((await loadWorkspace(json))?.members.length, 2);
  assert.equal((await loadWorkspace(ts))?.file, "sdkloom.workspace.ts");
  assert.equal(await loadWorkspace(files({ "other.txt": "" })), undefined);
});

test("loadWorkspace refuses two manifests and an unreadable one", async () => {
  const both = files({ "sdkloom.workspace.json": JSON.stringify(MANIFEST), "sdkloom.workspace.ts": "export default {};\n" });
  const broken = files({ "sdkloom.workspace.json": "{" });

  await assert.rejects(loadWorkspace(both), /has both sdkloom\.workspace\.json and sdkloom\.workspace\.ts/);
  await assert.rejects(loadWorkspace(broken), /sdkloom\.workspace\.json: cannot be read/);
});

const PROJECT = { name: "petstore", version: "1.0.0", source: "sdk/index.ts", targets: { typescript: { package: "pets" } } };

test("a project reads the workspace defaults under its own config, and the entry between them", async () => {
  const root = files({
    "sdkloom.workspace.json": JSON.stringify({
      defaults: { tests: "spec", scenarios: "cases", publish: { license: "Apache-2.0", homepage: "https://acme.example" }, targets: { typescript: { outDir: "out/ts" }, python: { package: "acme-{name}" } } },
      sdks: { pets: { root: "sdks/pets", scenarios: "pet-cases", publish: { license: "MIT" } }, orders: { root: "sdks/orders" } },
    }),
    "sdks/pets/sdkloom.config.ts": config({ ...PROJECT, tests: "pet-tests", targets: { typescript: { package: "pets" }, python: null } }),
    "sdks/orders/sdkloom.config.ts": config({ ...PROJECT, name: "orders", version: "3.1.0" }),
  });

  const pets = await loadConfig(join(root, "sdks/pets"));
  const orders = await loadConfig(join(root, "sdks/orders"));

  assert.equal(pets.tests, "pet-tests");
  assert.equal(pets.scenarios, "pet-cases");
  assert.deepEqual(pets.publish, { license: "MIT", homepage: "https://acme.example" });
  assert.deepEqual(pets.targets, { typescript: { package: "pets", outDir: "out/ts" } });
  assert.equal(orders.version, "3.1.0");
  assert.equal(orders.tests, "spec");
  assert.deepEqual(orders.targets, { typescript: { package: "pets", outDir: "out/ts" }, python: { package: "acme-orders" } });
});

test("a project outside any manifest, or one the manifest does not list, reads only its own config", async () => {
  const root = files({
    "sdkloom.workspace.json": JSON.stringify({ defaults: { tests: "spec" }, sdks: { pets: { root: "sdks/pets" } } }),
    "sdks/pets/sdkloom.config.ts": config(PROJECT),
    "sdks/unlisted/sdkloom.config.ts": config(PROJECT),
  });

  assert.equal((await loadConfig(join(root, "sdks/pets"))).tests, "spec");
  assert.equal((await loadConfig(join(root, "sdks/unlisted"))).tests, undefined);
  assert.equal(await membershipOf(join(root, "sdks/unlisted")), undefined);
  assert.equal((await membershipOf(join(root, "sdks/pets")))?.member.name, "pets");
});

test("settings can come from the workspace alone: a config may leave out what the defaults give", async () => {
  const root = files({
    "sdkloom.workspace.json": JSON.stringify({ defaults: { source: "sdk/index.ts", targets: { typescript: { package: "@acme/{name}" } } }, sdks: { pets: { root: "sdks/pets", version: "0.4.0" } } }),
    "sdks/pets/sdkloom.config.ts": config({ name: "petstore" }),
  });

  const loaded = await loadConfig(join(root, "sdks/pets"));

  assert.deepEqual(loaded, { name: "petstore", version: "0.4.0", source: "sdk/index.ts", targets: { typescript: { package: "@acme/pets" } } });
});

test("a project that is still missing a required field after merging says which", async () => {
  const root = files({
    "sdkloom.workspace.json": JSON.stringify(MANIFEST),
    "sdks/pets/sdkloom.config.ts": config({ name: "petstore", source: "sdk/index.ts", targets: {} }),
  });

  await assert.rejects(loadConfig(join(root, "sdks/pets")), /"version" must be a string/);
  await assert.rejects(loadProject(join(root, "sdks/orders")), /sdkloom\.config\.ts not found/);
});

test("an invalid manifest above a project is reported, naming the manifest", async () => {
  const root = files({ "sdkloom.workspace.json": JSON.stringify({ sdks: {} }), "sdks/pets/sdkloom.config.ts": config(PROJECT) });

  await assert.rejects(loadConfig(join(root, "sdks/pets")), /sdkloom\.workspace\.json: "sdks" must list at least one SDK/);
});

test("release tags: <sdk>/v<version> first in a workspace, v<version> otherwise", () => {
  assert.deepEqual(releaseTags("1.2.3"), ["v1.2.3"]);
  assert.deepEqual(releaseTags("1.2.3", "pets"), ["pets/v1.2.3", "v1.2.3"]);
});
