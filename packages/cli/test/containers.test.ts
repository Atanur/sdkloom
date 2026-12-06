import { test } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { containerCommand, containerImage, containerRoot } from "../src/containers.ts";

test("each language runs in its official image", () => {
  assert.equal(containerImage("python", "2.7"), "python:2.7-slim");
  assert.equal(containerImage("java", "8"), "eclipse-temurin:8-jdk");
  assert.equal(containerImage("typescript", "18"), "node:18-slim");
});

test("the container sees the project, sdkloom and this run's temporary files at the same paths", () => {
  const argv = containerCommand("python", "2.7", "/work/project");

  assert.deepEqual(argv.slice(1, 4), ["run", "--rm", "-i"]);
  assert.ok(argv.includes("/work/project:/work/project") && argv.includes(`${containerRoot()}:${containerRoot()}`), argv.join(" "));
  assert.ok(!argv.includes(`${tmpdir()}:${tmpdir()}`), argv.join(" "));
  assert.deepEqual(argv.slice(argv.indexOf("-w"), argv.indexOf("-w") + 2), ["-w", "/work/project"]);
  assert.ok(argv.includes("--network=none"));
  assert.ok(argv.includes("PYTHONPATH"));
  assert.ok(argv.includes("HOME=/tmp"));
  if (process.getuid !== undefined) assert.ok(argv.includes("--user") && argv.includes(`${process.getuid()}:${process.getgid?.() ?? 0}`));
  assert.deepEqual(argv.slice(-2), ["python:2.7-slim", "python"]);
});
