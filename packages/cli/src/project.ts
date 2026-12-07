// Loads an SDK project: sdkloom.config.ts and the definition it points to.

import { existsSync } from "node:fs";
import { join } from "node:path";
import type { SdkDef, SdkloomConfig } from "@sdkloom/core";
import { importDefault, isRecord } from "./import-default.ts";
import { layersOf, membershipOf, mergeSettings, type Settings } from "./workspace.ts";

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
  /** The SDK's name in a workspace manifest; undefined for a project that is not part of a workspace. */
  readonly workspaceSdk?: string;
}

/** The tags that mark a release of this version: in a workspace "<sdk>/v<version>" first, as versions are independent. */
export function releaseTags(version: string, workspaceSdk?: string): readonly string[] {
  return workspaceSdk === undefined ? [`v${version}`] : [`${workspaceSdk}/v${version}`, `v${version}`];
}

function checkConfig(value: unknown): SdkloomConfig {
  if (!isRecord(value)) throw new ProjectError(`${CONFIG_FILE} must export default defineConfig({ ... })`);
  for (const key of ["name", "version", "source"]) {
    if (typeof value[key] !== "string") throw new ProjectError(`${CONFIG_FILE}: "${key}" must be a string`);
  }
  if (!isRecord(value["targets"])) throw new ProjectError(`${CONFIG_FILE}: "targets" must be an object`);
  return value as unknown as SdkloomConfig;
}

interface LoadedConfig {
  readonly config: SdkloomConfig;
  readonly workspaceSdk?: string;
}

/**
 * sdkloom.config.ts on top of what its workspace gives it: the organization defaults, then the manifest entry. A
 * project no manifest lists is just its own file.
 */
async function readConfig(root: string): Promise<LoadedConfig> {
  const configPath = join(root, CONFIG_FILE);
  if (!existsSync(configPath)) throw new ProjectError(`${CONFIG_FILE} not found in ${root}; run "sdkloom init" to create a project`);
  const own = await importDefault(configPath);
  if (!isRecord(own)) throw new ProjectError(`${CONFIG_FILE} must export default defineConfig({ ... })`);
  const membership = await membershipOf(root);
  if (membership === undefined) return { config: checkConfig(own) };
  const merged = [...layersOf(membership.workspace, membership.member), own as Settings].reduce<Settings | undefined>((lower, layer) => mergeSettings(lower, layer), undefined);
  return { config: checkConfig(merged), workspaceSdk: membership.member.name };
}

/** The project's sdkloom.config.ts alone (with its workspace's settings), without loading the definition it points to. */
export async function loadConfig(root: string): Promise<SdkloomConfig> {
  return (await readConfig(root)).config;
}

export async function loadProject(root: string): Promise<Project> {
  const { config, workspaceSdk } = await readConfig(root);

  const sourcePath = join(root, config.source);
  if (!existsSync(sourcePath)) throw new ProjectError(`${config.source} not found (set by "source" in ${CONFIG_FILE})`);
  const definition = await importDefault(sourcePath);
  if (!isRecord(definition) || definition["kind"] !== "sdk") throw new ProjectError(`${config.source} must export default sdk(...)`);

  return { root, config, definition: definition as unknown as SdkDef, ...(workspaceSdk === undefined ? {} : { workspaceSdk }) };
}
