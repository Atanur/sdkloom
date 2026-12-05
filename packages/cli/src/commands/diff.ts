// sdkloom diff [--against <ref>] — API changes since a release, classified per language, with the version they need.

import { bumpOf, diffApi, LANGUAGES, nextVersion, type Change } from "@sdkloom/differ";
import type { Ir } from "@sdkloom/ir";
import { API_FILE, buildInMemory } from "../build.ts";
import { gitHasRef, gitShow } from "../git.ts";
import type { Io } from "../io.ts";
import { loadProject, type Project } from "../project.ts";
import { messageOf } from "./build.ts";

export interface Comparison {
  readonly project: Project;
  readonly ref: string;
  readonly before: Ir;
  readonly after: Ir;
  readonly changes: readonly Change[];
}

/** The release to compare with: the tag of the current version (v1.2.3) if it exists, else HEAD. */
export function baselineRef(root: string, version: string, against: string | undefined): string {
  if (against !== undefined) return against;
  return gitHasRef(root, `v${version}`) ? `v${version}` : "HEAD";
}

export async function compare(root: string, against: string | undefined): Promise<Comparison> {
  const project = await loadProject(root);
  const after = buildInMemory(project).ir;
  const ref = baselineRef(root, project.config.version, against);
  const text = gitShow(root, ref, API_FILE);
  if (text === undefined) throw new Error(`no ${API_FILE} at ${ref}; build and commit it first, or pass --against <ref>`);
  const before = JSON.parse(text) as Ir;
  return { project, ref, before, after, changes: diffApi(before, after) };
}

function bumps(change: Change): string {
  const values = new Set(LANGUAGES.map((language) => change.bump[language]));
  if (values.size === 1) return change.bump.typescript;
  return LANGUAGES.map((language) => `${language} ${change.bump[language]}`).join(", ");
}

export function reportChanges(comparison: Comparison, io: Io): void {
  const { changes, ref, project } = comparison;
  if (changes.length === 0) {
    io.out(`no API changes since ${ref}`);
  } else {
    io.out(`API changes since ${ref}:`);
    changes.forEach((change) => io.out(`  ${change.rule.padEnd(24)} ${change.path}: ${change.message} [${bumps(change)}]`));
  }
  const bump = bumpOf(changes);
  const perLanguage = LANGUAGES.map((language) => `${language} ${bumpOf(changes, language)}`).join(", ");
  io.out(`needs a ${bump} release (${perLanguage}): ${project.config.version} → ${nextVersion(project.config.version, bump)}`);
}

export async function diffCommand(io: Io, against: string | undefined): Promise<number> {
  try {
    reportChanges(await compare(io.cwd, against), io);
    return 0;
  } catch (error: unknown) {
    io.err(messageOf(error));
    return 1;
  }
}
