import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { included, kitProfiles } from "../src/profiles.ts";

test("a kit without versions.json has a default line with its supported range and nothing to test", () => {
  const dir = mkdtempSync(join(tmpdir(), "sdkloom-profiles-"));

  const { base, variants } = kitProfiles(dir, ">=1.0");

  assert.deepEqual(base, { name: "default", range: ">=1.0", test: [], strategies: {}, exclude: [] });
  assert.equal(variants.size, 0);
});

test("the default line and variants come from versions.json, and an invalid file is refused", () => {
  const dir = mkdtempSync(join(tmpdir(), "sdkloom-profiles-"));
  writeFileSync(
    join(dir, "versions.json"),
    JSON.stringify({ default: { range: ">=11", test: ["11"] }, variants: { jdk8: { range: ">=8 <11", test: ["8"], strategies: { release: "8" }, exclude: ["JdkTransport.java"] } } }),
  );

  const { base, variants } = kitProfiles(dir, ">=11");

  assert.equal(base.name, "default");
  assert.deepEqual(variants.get("jdk8"), { name: "jdk8", range: ">=8 <11", test: ["8"], strategies: { release: "8" }, exclude: ["JdkTransport.java"] });

  writeFileSync(join(dir, "versions.json"), JSON.stringify({ default: { range: ">=11" } }));
  assert.throws(() => kitProfiles(dir, ">=11"), /versions\.json is invalid: default: must be an object with range and test/);
});

test("an excluded file leaves out the file and its tests, wherever the path starts", () => {
  const profile = { name: "jdk8", range: "8", test: ["8"], strategies: {}, exclude: ["JdkTransport.java", "transport_async.py"] };

  assert.equal(included(profile, "JdkTransport.java"), false);
  assert.equal(included(profile, "/kits/java/src/dev/sdkloom/runtime/JdkTransport.java"), false);
  assert.equal(included(profile, "/kits/java/tests/dev/sdkloom/runtime/JdkTransportTest.java"), false);
  assert.equal(included(profile, "tests/test_transport_async.py"), false);
  assert.equal(included(profile, "UrlConnectionTransport.java"), true);
  assert.equal(included(profile, "MyJdkTransport.java"), true);
});
