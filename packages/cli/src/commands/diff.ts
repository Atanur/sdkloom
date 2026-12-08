// sdkloom diff [--against <ref> | --baseline <file>] — API changes since a release, classified per language, with the
// version they need. For CI: --fail-on <bump> exits 1, --json and --sarif print the same changes for tools.

import { bumpOf, diffApi, diffSupport, LANGUAGES, nextVersion, type Bump, type Change, type Language } from "@sdkloom/differ";
import type { Ir } from "@sdkloom/ir";
import { API_FILE, buildInMemory, LOCK_FILE } from "../build.ts";
import { bumpsOf, diffReport, sarifLog, type Format } from "./diff-report.ts";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { gitHasRef, gitListFiles, gitShow } from "../git.ts";
import { readJson, toPosix, type Io } from "../io.ts";
import { loadProject, releaseTags, type Project } from "../project.ts";
import { messageOf } from "./build.ts";

export interface Comparison {
  readonly project: Project;
  /** The git ref or api.json file the SDK was compared with. */
  readonly ref: string;
  readonly before: Ir;
  readonly after: Ir;
  readonly changes: readonly Change[];
  /** The SDK's target languages: a change that only breaks a language the SDK does not have needs no major release. */
  readonly languages: readonly Language[];
}

export interface DiffOptions {
  /** A git ref whose api.json is the released API. Default: the tag of the current version, else HEAD. */
  readonly against?: string;
  /** An api.json file to compare with, instead of a git ref. */
  readonly baseline?: string;
  /** Also run the baseline's scenarios and tests against the SDK built now. Needs a git ref. */
  readonly behavior?: boolean;
  /** Exit 1 when the changes need this release or a larger one. */
  readonly failOn?: Bump;
  readonly format?: Format;
}

const RANK: Readonly<Record<Bump, number>> = { patch: 0, minor: 1, major: 2 };

/** The release to compare with: the tag of the current version (v1.2.3; in a workspace <sdk>/v1.2.3 first) if it exists, else HEAD. */
export function baselineRef(root: string, version: string, against: string | undefined, workspaceSdk?: string): string {
  if (against !== undefined) return against;
  return releaseTags(version, workspaceSdk).find((tag) => gitHasRef(root, tag)) ?? "HEAD";
}

/** language → supported range, from the profiles in a lock ("python@>=3.8"). */
function supportOf(lockText: string | undefined): Partial<Record<Language, string>> {
  if (lockText === undefined) return {};
  const lock = JSON.parse(lockText) as { readonly targets?: Readonly<Record<string, { readonly profile?: string }>> };
  return Object.fromEntries(
    Object.entries(lock.targets ?? {}).flatMap(([language, target]) => (target.profile === undefined ? [] : [[language, target.profile.slice(target.profile.indexOf("@") + 1)]])),
  );
}

export async function compare(root: string, against: string | undefined, baseline?: string, configFile?: string): Promise<Comparison> {
  const project = await loadProject(root, configFile);
  const build = buildInMemory(project);
  const after = build.ir;
  // A baseline file comes on its own: without the released lock there are no supported ranges to compare.
  const ref = baseline === undefined ? baselineRef(root, project.config.version, against, project.workspaceSdk) : toPosix(baseline);
  const releasedLock = baseline === undefined ? gitShow(root, ref, LOCK_FILE) : undefined;
  const support = diffSupport(supportOf(releasedLock), supportOf(build.lock));
  const before = baseline === undefined ? releasedApi(root, ref) : savedApi(root, baseline);
  const languages = LANGUAGES.filter((language) => project.config.targets[language] !== undefined);
  return { project, ref, before, after, changes: [...diffApi(before, after), ...support], languages };
}

/** The api.json of a git ref. */
function releasedApi(root: string, ref: string): Ir {
  const text = gitShow(root, ref, API_FILE);
  if (text === undefined) throw new Error(`no ${API_FILE} at ${ref}; build and commit it first, or pass --against <ref>`);
  return apiOf(JSON.parse(text) as unknown, ref);
}

/** The api.json of a file: a baseline that is not in this repository's history, such as a downloaded build artifact. */
function savedApi(root: string, path: string): Ir {
  const result = readJson(resolve(root, path), toPosix(path));
  if (!result.ok) throw new Error(result.message);
  return apiOf(result.value, toPosix(path));
}

function apiOf(value: unknown, ref: string): Ir {
  const candidate = value as Partial<Ir> | null;
  if (typeof candidate !== "object" || candidate === null || candidate.irVersion !== 0 || !Array.isArray(candidate.operations)) throw new Error(`${ref} is not an ${API_FILE} file`);
  return candidate as Ir;
}

export function reportChanges(comparison: Comparison, io: Io): void {
  const { changes, ref, project, languages } = comparison;
  if (changes.length === 0) {
    io.out(`no API changes since ${ref}`);
  } else {
    io.out(`API changes since ${ref}:`);
    changes.forEach((change) => io.out(`  ${change.rule.padEnd(24)} ${change.path}: ${change.message} [${bumpsOf(change, languages)}]`));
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

export async function diffCommand(io: Io, options: DiffOptions): Promise<number> {
  try {
    if (options.behavior === true && options.baseline !== undefined) throw new Error("--behavior needs --against <ref>: a baseline file comes without scenarios or tests");
    const comparison = await compare(io.cwd, options.against, options.baseline, io.config);
    // Progress and test output would break a JSON or SARIF document, so they go to stderr there.
    const progress: Io = options.format === undefined ? io : { ...io, out: io.err };
    const passed = options.behavior === true ? await behavior(comparison, progress) : undefined;
    const report = diffReport(comparison, passed);
    if (options.format === "json") io.out(JSON.stringify(report, null, 2));
    else if (options.format === "sarif") io.out(sarifLog(report.changes, comparison.languages));
    else reportChanges(comparison, io);
    // Without a change no release is needed, whatever --fail-on asks for.
    if (options.failOn !== undefined && report.changes.length > 0 && RANK[report.bump] >= RANK[options.failOn]) {
      io.err(`the API changes need a ${report.bump} release; --fail-on ${options.failOn}`);
      return 1;
    }
    return passed === false ? 1 : 0;
  } catch (error: unknown) {
    io.err(messageOf(error));
    return 1;
  }
}
