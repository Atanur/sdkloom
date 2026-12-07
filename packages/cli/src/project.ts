// Loads an SDK project: sdkloom.config.ts and the definition it points to.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { SdkDef, SdkloomConfig } from "@sdkloom/core";

export const CONFIG_FILE = "sdkloom.config.ts";

export class ProjectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProjectError";
  }
}

export interface Project {
  readonly root: string;
  readonly config: SdkloomConfig;
  readonly definition: SdkDef;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

let loads = 0;

/** Imports a module's default export, bypassing the module cache so edits are picked up. */
async function importDefault(path: string): Promise<unknown> {
  loads += 1;
  const module = (await import(`${pathToFileURL(path).href}?load=${loads}`)) as { readonly default?: unknown };
  return module.default;
}

function checkConfig(value: unknown): SdkloomConfig {
  if (!isRecord(value)) throw new ProjectError(`${CONFIG_FILE} must export default defineConfig({ ... })`);
  for (const key of ["name", "version", "source"]) {
    if (typeof value[key] !== "string") throw new ProjectError(`${CONFIG_FILE}: "${key}" must be a string`);
  }
  if (!isRecord(value["targets"])) throw new ProjectError(`${CONFIG_FILE}: "targets" must be an object`);
  return value as unknown as SdkloomConfig;
}

/** The project's sdkloom.config.ts alone, without loading the definition it points to. */
export async function loadConfig(root: string): Promise<SdkloomConfig> {
  const configPath = join(root, CONFIG_FILE);
  if (!existsSync(configPath)) throw new ProjectError(`${CONFIG_FILE} not found in ${root}; run "sdkloom init" to create a project`);
  return checkConfig(await importDefault(configPath));
}

export async function loadProject(root: string): Promise<Project> {
  const config = await loadConfig(root);

  const sourcePath = join(root, config.source);
  if (!existsSync(sourcePath)) throw new ProjectError(`${config.source} not found (set by "source" in ${CONFIG_FILE})`);
  const definition = await importDefault(sourcePath);
  if (!isRecord(definition) || definition["kind"] !== "sdk") throw new ProjectError(`${config.source} must export default sdk(...)`);

  return { root, config, definition: definition as unknown as SdkDef };
}
