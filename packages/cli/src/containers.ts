// Runtimes from official container images, for versions not installed here (`sdkloom test --container`).
// The images are runtime environments, not libraries: python:2.7-slim, eclipse-temurin:8-jdk, node:18-slim.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Language } from "./kits.ts";
import { languageModule } from "./languages/index.ts";

export const DOCKER = process.env["SDKLOOM_DOCKER"] ?? "docker";

/** The sdkloom checkout: harness scripts and kits live here. */
const SDKLOOM_ROOT = join(import.meta.dirname, "..", "..", "..");

let root: string | undefined;

/** The one host directory this run's containers may write to; test files are created under it. */
export function containerRoot(): string {
  root ??= mkdtempSync(join(tmpdir(), "sdkloom-container-"));
  return root;
}

/** Deletes the directory containerRoot() made, for a command that must leave nothing behind; the next call makes a new one. */
export function releaseContainerRoot(): void {
  if (root !== undefined) rmSync(root, { recursive: true, force: true });
  root = undefined;
}

/**
 * Variables the harnesses, test runners and language modules set (Go, cargo and dotnet stay offline and quiet); forwarded
 * from sdkloom's environment into the container.
 */
const FORWARDED = [
  "PYTHONPATH",
  "PYTHONDONTWRITEBYTECODE",
  "PYTHONIOENCODING",
  "GOTOOLCHAIN",
  "GOFLAGS",
  "GOPROXY",
  "GOWORK",
  "CARGO_NET_OFFLINE",
  "DOTNET_NOLOGO",
  "DOTNET_CLI_TELEMETRY_OPTOUT",
  "DOTNET_SKIP_FIRST_TIME_EXPERIENCE",
];

export function containerImage(language: Language, version: string): string {
  return languageModule(language).toolchain.image(version);
}

let available: boolean | undefined;

/** Whether a container engine answers; asked once per run. */
export function containersAvailable(): boolean {
  if (available === undefined) {
    const probe = spawnSync(DOCKER, ["version", "--format", "{{.Server.Version}}"], { encoding: "utf8", timeout: 20_000 });
    available = probe.error === undefined && probe.status === 0;
  }
  return available;
}

const PULL_TIMEOUT_MS = 600_000;
const pulled = new Map<string, string | false>();

/**
 * Makes sure the image is here before any test runs in it: a first pull can take minutes, longer than a test run may.
 * Returns the image at the digest it resolved to (so a moved tag cannot change what runs), or undefined when it cannot
 * be pulled (offline, unknown tag) or has no repository digest.
 */
export function ensureImage(image: string): string | undefined {
  const known = pulled.get(image);
  if (known !== undefined) return known === false ? undefined : known;
  const present = spawnSync(DOCKER, ["image", "inspect", "--format", "{{.Id}}", image], { encoding: "utf8", timeout: 20_000 });
  const ok = present.status === 0 || spawnSync(DOCKER, ["pull", "--quiet", image], { encoding: "utf8", timeout: PULL_TIMEOUT_MS }).status === 0;
  if (!ok) {
    pulled.set(image, false);
    return undefined;
  }
  const digest = spawnSync(DOCKER, ["image", "inspect", "--format", "{{index .RepoDigests 0}}", image], { encoding: "utf8", timeout: 20_000 }).stdout?.trim() ?? "";
  if (digest === "") {
    pulled.set(image, false);
    return undefined;
  }
  pulled.set(image, digest);
  return digest;
}

/**
 * The argv prefix that runs the language's tool in its image. The project, sdkloom's own files and this run's temporary
 * directory are mounted at the same place, so they mean the same inside and outside. The container has no network, runs
 * as the invoking user where the platform has one, and runs the image by digest when it was resolved.
 */
export function containerCommand(language: Language, version: string, projectRoot: string, image = containerImage(language, version)): string[] {
  const mounts = [...new Set([projectRoot, SDKLOOM_ROOT, containerRoot()])];
  const uid = process.getuid?.();
  const gid = process.getgid?.();
  return [
    DOCKER,
    "run",
    "--rm",
    "-i",
    "--network=none",
    ...(uid === undefined || gid === undefined ? [] : ["--user", `${uid}:${gid}`]),
    "-e",
    "HOME=/tmp",
    ...mounts.flatMap((path) => ["-v", `${path}:${path}`]),
    "-w",
    projectRoot,
    ...FORWARDED.flatMap((name) => ["-e", name]),
    image,
    languageModule(language).toolchain.tool,
  ];
}
