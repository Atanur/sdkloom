// The workspace manifest: sdkloom.workspace.json (or .ts) at the root of a portfolio of SDK projects. It lists the SDKs,
// each in a directory of its own, and holds organization defaults they inherit. The defaults are one more layer under an
// SDK's own sdkloom.config.ts, applied wherever the config is loaded, so `cd sdks/pets && sdkloom build` and
// `sdkloom build --sdk pets` from the root read the same configuration.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { LANGUAGES } from "@sdkloom/differ";
import { importDefault, isRecord } from "./import-default.ts";
import { containedPath, toPosix } from "./io.ts";

export const WORKSPACE_FILES = ["sdkloom.workspace.json", "sdkloom.workspace.ts"] as const;

export class WorkspaceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceError";
  }
}

export type Settings = Readonly<Record<string, unknown>>;

/** One SDK of a workspace. */
export interface Member {
  readonly name: string;
  /** Absolute path of the SDK's directory. */
  readonly root: string;
  /** Settings the manifest entry gives this SDK alone (everything but `root`). */
  readonly overrides: Settings;
}

export interface Workspace {
  /** The directory that holds the manifest. */
  readonly root: string;
  readonly file: string;
  readonly defaults: Settings;
  /** In manifest order. */
  readonly members: readonly Member[];
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const TEXT_SETTINGS = ["source", "tests", "scenarios", "gate"] as const;
const SETTINGS = [...TEXT_SETTINGS, "targets", "publish", "docs"];

function checkSettings(value: unknown, where: string, file: string, extra: readonly string[]): Settings {
  if (!isRecord(value)) throw new WorkspaceError(`${file}: ${where} must be an object`);
  const known = [...SETTINGS, ...extra];
  for (const key of Object.keys(value)) {
    if (!known.includes(key)) throw new WorkspaceError(`${file}: ${where} has an unknown setting "${key}"; known settings: ${known.join(", ")}`);
  }
  for (const key of TEXT_SETTINGS) {
    if (value[key] !== undefined && (typeof value[key] !== "string" || value[key] === "")) throw new WorkspaceError(`${file}: ${where}.${key} must be a non-empty string`);
  }
  if (value["publish"] !== undefined && !isRecord(value["publish"])) throw new WorkspaceError(`${file}: ${where}.publish must be an object`);
  if (value["docs"] !== undefined && !isRecord(value["docs"])) throw new WorkspaceError(`${file}: ${where}.docs must be an object`);
  const targets = value["targets"];
  if (targets !== undefined) {
    if (!isRecord(targets)) throw new WorkspaceError(`${file}: ${where}.targets must be an object`);
    for (const [language, target] of Object.entries(targets)) {
      if (!(LANGUAGES as readonly string[]).includes(language)) throw new WorkspaceError(`${file}: ${where}.targets.${language} is not a language; the languages are ${LANGUAGES.join(", ")}`);
      if (target !== null && !isRecord(target)) throw new WorkspaceError(`${file}: ${where}.targets.${language} must be an object, or null to leave the target out`);
    }
  }
  return value;
}

function checkMember(name: string, value: unknown, root: string, file: string): Member {
  if (!NAME.test(name)) throw new WorkspaceError(`${file}: SDK name "${name}" must start with a letter or digit and use only letters, digits, ".", "_" and "-"`);
  const where = `sdks.${name}`;
  const settings = checkSettings(value, where, file, ["root", "version"]);
  if (typeof settings["root"] !== "string") throw new WorkspaceError(`${file}: ${where}.root must be the SDK's directory, a string`);
  if (settings["version"] !== undefined && typeof settings["version"] !== "string") throw new WorkspaceError(`${file}: ${where}.version must be a string`);
  const { root: directory, ...overrides } = settings;
  let path: string;
  try {
    path = containedPath(root, directory as string, `${where}.root`);
  } catch (error: unknown) {
    throw new WorkspaceError(`${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
  return { name, root: path, overrides };
}

/** Validates a manifest read from `file` in directory `root`. Nothing is run; every problem names the manifest. */
export function parseWorkspace(value: unknown, root: string, file: string): Workspace {
  if (!isRecord(value)) throw new WorkspaceError(`${file} must be a JSON object (or export default defineWorkspace({ ... }))`);
  for (const key of Object.keys(value)) {
    if (key !== "defaults" && key !== "sdks" && key !== "$schema") throw new WorkspaceError(`${file}: unknown key "${key}"; a workspace has "defaults" and "sdks"`);
  }
  const defaults = value["defaults"] === undefined ? {} : checkSettings(value["defaults"], "defaults", file, []);
  const sdks = value["sdks"];
  if (!isRecord(sdks) || Object.keys(sdks).length === 0) throw new WorkspaceError(`${file}: "sdks" must list at least one SDK as { "<name>": { "root": "<directory>" } }`);
  const members = Object.entries(sdks).map(([name, entry]) => checkMember(name, entry, root, file));
  members.forEach((member, index) => {
    const here = toPosix(relative(root, member.root));
    for (const other of members.slice(index + 1)) {
      const there = toPosix(relative(root, other.root));
      if (here === there || here.startsWith(`${there}/`) || there.startsWith(`${here}/`)) {
        throw new WorkspaceError(`${file}: SDKs ${member.name} and ${other.name} share the directory ${here === there ? here : "tree"}; every SDK needs a directory of its own`);
      }
    }
  });
  return { root, file, defaults, members };
}

/** The manifest in exactly `dir`, loaded and validated; undefined when `dir` has none. */
export async function loadWorkspace(dir: string): Promise<Workspace | undefined> {
  const present = WORKSPACE_FILES.filter((file) => existsSync(join(dir, file)));
  if (present.length === 0) return undefined;
  if (present.length > 1) throw new WorkspaceError(`${dir} has both ${present.join(" and ")}; keep one`);
  const file = present[0] as string;
  let value: unknown;
  try {
    if (file.endsWith(".json")) value = JSON.parse(readFileSync(join(dir, file), "utf8"));
    else value = await importDefault(join(dir, file));
  } catch (error: unknown) {
    throw new WorkspaceError(`${file}: cannot be read (${error instanceof Error ? error.message : String(error)})`);
  }
  return parseWorkspace(value, dir, file);
}

/** Overlays `upper` on `lower`: objects merge key by key, anything else replaces, and null removes the key. */
export function mergeSettings(lower: Settings | undefined, upper: Settings): Settings {
  const merged: Record<string, unknown> = { ...lower };
  for (const [key, value] of Object.entries(upper)) {
    const below = merged[key];
    if (value === null) delete merged[key];
    else if (isRecord(value)) merged[key] = mergeSettings(isRecord(below) ? below : undefined, value);
    else merged[key] = value;
  }
  return merged;
}

function expandName(value: unknown, name: string): unknown {
  if (typeof value === "string") return value.replaceAll("{name}", name);
  if (Array.isArray(value)) return value.map((item) => expandName(item, name));
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, expandName(item, name)]));
  return value;
}

/** A gate path is relative to the file that names it; the merged config wants it relative to the SDK. */
function gateForSdk(settings: Settings, from: string, sdkRoot: string): Settings {
  const gate = settings["gate"];
  return typeof gate === "string" ? { ...settings, gate: toPosix(relative(sdkRoot, resolve(from, gate))) } : settings;
}

/**
 * What the workspace contributes to one SDK's configuration, lowest layer first: the organization defaults (with {name}
 * filled in), then the manifest entry. The SDK's own sdkloom.config.ts goes on top of both.
 */
export function layersOf(workspace: Workspace, member: Member): readonly Settings[] {
  const defaults = gateForSdk(expandName(workspace.defaults, member.name) as Settings, workspace.root, member.root);
  return [defaults, gateForSdk(member.overrides, workspace.root, member.root)];
}

export interface Membership {
  readonly workspace: Workspace;
  readonly member: Member;
}

/** The workspace that lists `root` as one of its SDKs, found in the nearest directory above it that has a manifest. */
export async function membershipOf(root: string): Promise<Membership | undefined> {
  const here = resolve(root);
  for (let dir = dirname(here); ; dir = dirname(dir)) {
    const workspace = await loadWorkspace(dir);
    if (workspace !== undefined) {
      const member = workspace.members.find((candidate) => candidate.root === here);
      return member === undefined ? undefined : { workspace, member };
    }
    if (dirname(dir) === dir) return undefined;
  }
}
