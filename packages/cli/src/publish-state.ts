// The publish ledger: dist/publish-state.json records, per release version and target, what a registry accepted (or
// refused), so a release that failed half-way can be finished without uploading an existing — immutable — version again.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface PublishEntry {
  readonly status: "published" | "failed";
  /** The registry URL the upload went to; the same version on another registry is a different upload. */
  readonly registry: string;
  readonly sha256: string;
  readonly at: string;
  /** What the registry answered (a URL, a deployment id) for a published target. */
  readonly result?: string;
  /** Why a failed target failed. */
  readonly error?: string;
}

/** release version → target name → latest attempt. */
export interface PublishState {
  readonly schema: 1;
  readonly releases: Readonly<Record<string, Readonly<Record<string, PublishEntry>>>>;
}

export const EMPTY_STATE: PublishState = { schema: 1, releases: {} };

function isEntry(value: unknown): value is PublishEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Record<string, unknown>;
  return (entry["status"] === "published" || entry["status"] === "failed") && typeof entry["registry"] === "string" && typeof entry["sha256"] === "string" && typeof entry["at"] === "string";
}

function isState(value: unknown): value is PublishState {
  if (typeof value !== "object" || value === null) return false;
  const { schema, releases } = value as { schema?: unknown; releases?: unknown };
  if (schema !== 1 || typeof releases !== "object" || releases === null) return false;
  return Object.values(releases).every((targets) => typeof targets === "object" && targets !== null && Object.values(targets).every(isEntry));
}

/** The ledger at `path`; none yet is an empty ledger, a damaged one is an error (guessing could re-upload a version). */
export function readState(path: string): PublishState {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error: unknown) {
    if ((error as { readonly code?: unknown }).code === "ENOENT") return EMPTY_STATE;
    throw error;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`${path} is not valid JSON; fix it, or delete it if nothing of this release was uploaded`);
  }
  if (!isState(value)) throw new Error(`${path} is not a sdkloom publish ledger (schema 1); fix it, or delete it if nothing of this release was uploaded`);
  return value;
}

/** A copy of `state` with `entry` as the latest attempt of `target` in release `version`. */
export function withEntry(state: PublishState, version: string, target: string, entry: PublishEntry): PublishState {
  return { schema: 1, releases: { ...state.releases, [version]: { ...state.releases[version], [target]: entry } } };
}

/** The entry that says `target` is already on `registry` at `version`, if the ledger has one. */
export function publishedEntry(state: PublishState, version: string, target: string, registry: string): PublishEntry | undefined {
  const entry = state.releases[version]?.[target];
  return entry?.status === "published" && entry.registry === registry ? entry : undefined;
}

/** Writes the ledger through a temporary file, so an interrupted write never leaves half a ledger. */
export function writeState(path: string, state: PublishState): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(temporary, path);
}

/**
 * The command that uploads exactly `targets`; `--yes` is always there, because only a confirmed publish gets this far.
 * In a workspace it names the SDK, run from the workspace root.
 */
export function nextCommand(targets: readonly string[], workspaceSdk?: string): string {
  return `sdkloom publish --yes${workspaceSdk === undefined ? "" : ` --sdk ${workspaceSdk}`} ${targets.map((target) => `--target ${target}`).join(" ")}`.trimEnd();
}
