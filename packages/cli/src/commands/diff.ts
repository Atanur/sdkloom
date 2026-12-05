// sdkloom diff [--against <ref>] — API changes since a release, classified per language, with the version they need.

import { bumpOf, diffApi, diffSupport, LANGUAGES, nextVersion, type Change, type Language } from "@sdkloom/differ";
import type { Ir } from "@sdkloom/ir";
import { API_FILE, buildInMemory, LOCK_FILE } from "../build.ts";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gitHasRef, gitListFiles, gitShow } from "../git.ts";
import type { Io } from "../io.ts";
import { loadProject, type Project } from "../project.ts";
import { messageOf } from "./build.ts";

export interface Comparison {
  readonly project: Project;
  readonly ref: string;
  readonly before: Ir;
  readonly after: Ir;
  readonly changes: readonly Change[];
  /** The SDK's target languages: a change that only breaks a language the SDK does not have needs no major release. */
  readonly languages: readonly Language[];
}

/** The release to compare with: the tag of the current version (v1.2.3) if it exists, else HEAD. */
export function baselineRef(root: string, version: string, against: string | undefined): string {
  if (against !== undefined) return against;
  return gitHasRef(root, `v${version}`) ? `v${version}` : "HEAD";
}

/** language → supported range, from the profiles in a lock ("python@>=3.8"). */
function supportOf(lockText: string | undefined): Partial<Record<Language, string>> {
  if (lockText === undefined) return {};
  const lock = JSON.parse(lockText) as { readonly targets?: Readonly<Record<string, { readonly profile?: string }>> };
  return Object.fromEntries(
    Object.entries(lock.targets ?? {}).flatMap(([language, target]) => (target.profile === undefined ? [] : [[language, target.profile.slice(target.profile.indexOf("@") + 1)]])),
  );
}

export async function compare(root: string, against: string | undefined): Promise<Comparison> {
  const project = await loadProject(root);
  const build = buildInMemory(project);
  const after = build.ir;
  const ref = baselineRef(root, project.config.version, against);
  const text = gitShow(root, ref, API_FILE);
  if (text === undefined) throw new Error(`no ${API_FILE} at ${ref}; build and commit it first, or pass --against <ref>`);
  const before = JSON.parse(text) as Ir;
  const support = diffSupport(supportOf(gitShow(root, ref, LOCK_FILE)), supportOf(build.lock));
  const languages = LANGUAGES.filter((language) => project.config.targets[language] !== undefined);
  return { project, ref, before, after, changes: [...diffApi(before, after), ...support], languages };
}

function bumps(change: Change, languages: readonly Language[]): string {
  const values = [...new Set(languages.map((language) => change.bump[language]))];
  if (values.length === 1) return values[0] ?? "patch";
  return languages.map((language) => `${language} ${change.bump[language]}`).join(", ");
}

export function reportChanges(comparison: Comparison, io: Io): void {
  const { changes, ref, project, languages } = comparison;
  if (changes.length === 0) {
    io.out(`no API changes since ${ref}`);
  } else {
    io.out(`API changes since ${ref}:`);
    changes.forEach((change) => io.out(`  ${change.rule.padEnd(24)} ${change.path}: ${change.message} [${bumps(change, languages)}]`));
  }
  const bump = bumpOf(changes, languages);
  const perLanguage = languages.map((language) => `${language} ${bumpOf(changes, language)}`).join(", ");
  io.out(`needs a ${bump} release (${perLanguage}): ${project.config.version} → ${nextVersion(project.config.version, bump)}`);
}

/** Copies a directory as it was at a ref to the project root, so tests importing ../generated/… still resolve. */
function checkoutDir(root: string, ref: string, dir: string, target: string): number {
  const files = gitListFiles(root, ref, dir);
  for (const file of files) {
    const text = gitShow(root, ref, `${dir}/${file}`);
    if (text === undefined) continue;
    mkdirSync(dirname(join(root, target, file)), { recursive: true });
    writeFileSync(join(root, target, file), text);
  }
  return files.length;
}

const OLD_TESTS = ".sdkloom-previous-tests";
const OLD_SCENARIOS = ".sdkloom-previous-scenarios";

/** Runs the scenarios and tests of the earlier release against the SDK built now: a failure is a behavioural break. */
async function behavior(comparison: Comparison, io: Io): Promise<boolean> {
  const root = io.cwd;
  const { project, ref } = comparison;
  try {
    const tests = checkoutDir(root, ref, project.config.tests ?? "tests", OLD_TESTS);
    const scenarios = checkoutDir(root, ref, project.config.scenarios ?? "scenarios", OLD_SCENARIOS);
    io.out(`running ${scenarios} scenario file${scenarios === 1 ? "" : "s"} and ${tests} test file${tests === 1 ? "" : "s"} from ${ref} against the SDK built now`);
    const { runSuite } = await import("./test.ts");
    const passed = await runSuite(io, { scenariosDir: OLD_SCENARIOS, testsDir: OLD_TESTS, full: false });
    io.out(passed ? `the SDK still passes the scenarios and tests of ${ref}` : `behavioural break: the SDK fails scenarios or tests of ${ref}; that needs a major release`);
    return passed;
  } finally {
    rmSync(join(root, OLD_TESTS), { recursive: true, force: true });
    rmSync(join(root, OLD_SCENARIOS), { recursive: true, force: true });
  }
}

export async function diffCommand(io: Io, against: string | undefined, checkBehavior = false): Promise<number> {
  try {
    const comparison = await compare(io.cwd, against);
    reportChanges(comparison, io);
    if (checkBehavior && !(await behavior(comparison, io))) return 1;
    return 0;
  } catch (error: unknown) {
    io.err(messageOf(error));
    return 1;
  }
}
