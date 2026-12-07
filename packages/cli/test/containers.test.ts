import { test } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { containerCommand, containerImage, containerMounts, containerRoot, SDKLOOM_ROOT } from "../src/containers.ts";

test("each language runs in its official image", () => {
  assert.equal(containerImage("python", "2.7"), "python:2.7-slim");
  assert.equal(containerImage("java", "8"), "eclipse-temurin:8-jdk");
  assert.equal(containerImage("typescript", "18"), "node:18-slim");
});

test("the container sees the project, sdkloom and this run's temporary files at the same paths", () => {
  const argv = containerCommand("python", "2.7", "/work/project");

  assert.deepEqual(argv.slice(1, 4), ["run", "--rm", "-i"]);
  assert.ok(argv.includes("/work/project:/work/project") && argv.includes(`${containerRoot()}:${containerRoot()}`), argv.join(" "));
  assert.ok(argv.includes(`${SDKLOOM_ROOT}:${SDKLOOM_ROOT}:ro`), argv.join(" "));
  assert.ok(!argv.includes(`${tmpdir()}:${tmpdir()}`), argv.join(" "));
  assert.deepEqual(argv.slice(argv.indexOf("-w"), argv.indexOf("-w") + 2), ["-w", "/work/project"]);
  assert.ok(argv.includes("--network=none"));
  assert.ok(argv.includes("PYTHONPATH"));
  assert.ok(argv.includes("HOME=/tmp"));
  if (process.getuid !== undefined) assert.ok(argv.includes("--user") && argv.includes(`${process.getuid()}:${process.getgid?.() ?? 0}`));
  assert.deepEqual(argv.slice(-2), ["python:2.7-slim", "python"]);
});

test("sdkloom's own files are mounted read-only; only the project and this run's directory are writable", () => {
  const mounts = containerMounts("/work/project");

  assert.deepEqual(
    mounts.map(({ path, writable }) => [path, writable]),
    [[SDKLOOM_ROOT, false], ["/work/project", true], [containerRoot(), true]],
  );
  const volumes = containerCommand("go", "1.22", "/work/project").flatMap((arg, index, all) => (all[index - 1] === "-v" ? [arg] : []));
  assert.deepEqual(volumes.filter((volume) => volume.endsWith(":ro")), [`${SDKLOOM_ROOT}:${SDKLOOM_ROOT}:ro`]);
  assert.equal(volumes.length, 3);
});

test("a project that is the sdkloom checkout itself stays writable", () => {
  const mounts = containerMounts(SDKLOOM_ROOT);

  assert.deepEqual(
    mounts.map(({ path, writable }) => [path, writable]),
    [[SDKLOOM_ROOT, true], [containerRoot(), true]],
  );
});

test("the container is offline, unprivileged and cannot gain privileges", () => {
  const argv = containerCommand("java", "8", "/work/project");

  assert.ok(argv.includes("--network=none"));
  assert.ok(argv.includes("--cap-drop=ALL"));
  assert.ok(argv.includes("--security-opt=no-new-privileges"));
  assert.ok(!argv.includes("--privileged") && !argv.includes("--network=host"));
});

test("an image resolved to a digest is run by that digest, not by its tag", () => {
  const digest = `python@sha256:${"a".repeat(64)}`;
  const argv = containerCommand("python", "2.7", "/work/project", digest);

  assert.deepEqual(argv.slice(-2), [digest, "python"]);
  assert.ok(!argv.includes("python:2.7-slim"));
});
