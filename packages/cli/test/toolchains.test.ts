import { test } from "node:test";
import assert from "node:assert/strict";
import { matchesVersion, parseVersionOutput, resolveToolchain } from "../src/toolchains.ts";

test("version output is read the way each tool prints it", () => {
  assert.equal(parseVersionOutput("python", "Python 3.8.20\n"), "3.8.20");
  assert.equal(parseVersionOutput("java", 'openjdk version "1.8.0_512"\nOpenJDK Runtime'), "8.0.512");
  assert.equal(parseVersionOutput("java", 'openjdk version "11.0.33" 2026-10-20 LTS'), "11.0.33");
  assert.equal(parseVersionOutput("typescript", "v18.20.8\n"), "18.20.8");
  assert.equal(parseVersionOutput("python", "nonsense"), undefined);
});

test("a requested version matches by its leading parts", () => {
  assert.ok(matchesVersion("3.8.20", "3.8"));
  assert.ok(!matchesVersion("3.18.1", "3.1"));
  assert.ok(matchesVersion("21.0.3", "21"));
  assert.ok(!matchesVersion("2.1.0", "21"));
});

test("toolchains are found on this machine, and an explicit variable wins", () => {
  const current = resolveToolchain("typescript", process.versions.node.split(".")[0] ?? "");
  assert.equal(current?.command, process.execPath);
  assert.equal(resolveToolchain("python", "1.0"), undefined);
  const env = process.env as Record<string, string | undefined>;
  env["SDKLOOM_NODE_99"] = process.execPath;
  try {
    assert.equal(resolveToolchain("typescript", "99")?.command, process.execPath);
  } finally {
    delete env["SDKLOOM_NODE_99"];
  }
});
