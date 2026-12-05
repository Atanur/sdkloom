// Runtimes from official container images, for versions not installed here (`sdkloom test --container`).
// The images are runtime environments, not libraries: python:2.7-slim, eclipse-temurin:8-jdk, node:18-slim.

import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Language } from "./kits.ts";
import { languageModule } from "./languages/index.ts";

export const DOCKER = process.env["SDKLOOM_DOCKER"] ?? "docker";

/** The sdkloom checkout: harness scripts and kits live here. */
const SDKLOOM_ROOT = join(import.meta.dirname, "..", "..", "..");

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
const pulled = new Map<string, boolean>();

/**
 * Makes sure the image is here before any test runs in it: a first pull can take minutes, longer than a test run may.
 * Returns false when it cannot be pulled (offline, unknown tag).
 */
export function ensureImage(image: string): boolean {
  const known = pulled.get(image);
  if (known !== undefined) return known;
  const present = spawnSync(DOCKER, ["image", "inspect", "--format", "{{.Id}}", image], { encoding: "utf8", timeout: 20_000 });
  const ok = present.status === 0 || spawnSync(DOCKER, ["pull", "--quiet", image], { encoding: "utf8", timeout: PULL_TIMEOUT_MS }).status === 0;
  pulled.set(image, ok);
  return ok;
}

/**
 * The argv prefix that runs the language's tool in its image. Paths sdkloom passes (the project, sdkloom's own files
 * and temporary directories) are mounted at the same place, so they mean the same inside and outside.
 */
export function containerCommand(language: Language, version: string, projectRoot: string): string[] {
  const mounts = [...new Set([projectRoot, SDKLOOM_ROOT, tmpdir()])];
  return [
    DOCKER,
    "run",
    "--rm",
    "-i",
    ...mounts.flatMap((path) => ["-v", `${path}:${path}`]),
    "-w",
    projectRoot,
    ...FORWARDED.flatMap((name) => ["-e", name]),
    containerImage(language, version),
    languageModule(language).toolchain.tool,
  ];
}
