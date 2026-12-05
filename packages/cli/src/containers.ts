// Runtimes from official container images, for versions not installed here (`sdkloom test --container`).
// The images are runtime environments, not libraries: python:2.7-slim, eclipse-temurin:8-jdk, node:18-slim.

import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Language } from "./build.ts";

export const DOCKER = process.env["SDKLOOM_DOCKER"] ?? "docker";

/** The sdkloom checkout: harness scripts and kits live here. */
const SDKLOOM_ROOT = join(import.meta.dirname, "..", "..", "..");

/** Variables the harnesses and test runners read; forwarded from sdkloom's environment into the container. */
const FORWARDED = ["PYTHONPATH", "PYTHONDONTWRITEBYTECODE", "PYTHONIOENCODING"];

export function containerImage(language: Language, version: string): string {
  if (language === "python") return `python:${version}-slim`;
  if (language === "java") return `eclipse-temurin:${version}-jdk`;
  return `node:${version}-slim`;
}

const TOOL: Readonly<Record<Language, string>> = { python: "python", java: "java", typescript: "node" };

let available: boolean | undefined;

/** Whether a container engine answers; asked once per run. */
export function containersAvailable(): boolean {
  if (available === undefined) {
    const probe = spawnSync(DOCKER, ["version", "--format", "{{.Server.Version}}"], { encoding: "utf8", timeout: 20_000 });
    available = probe.error === undefined && probe.status === 0;
  }
  return available;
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
    TOOL[language],
  ];
}
