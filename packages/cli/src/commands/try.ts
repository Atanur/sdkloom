// sdkloom try <openapi-file>: import, build and test an OpenAPI document in a throw-away workspace, then report.
// It composes the commands that already exist (import, build, test) and writes only under the system temp directory,
// which it removes before it returns, so the project in the current directory is never touched.

import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extract } from "@sdkloom/core";
import { importOpenApi } from "@sdkloom/openapi";
import { buildInMemory } from "../build.ts";
import { releaseContainerRoot } from "../containers.ts";
import type { Io } from "../io.ts";
import { INIT_TARGETS, templateFiles, type InitTarget } from "../templates.ts";
import { installed, runtimesFor } from "../runtimes.ts";
import { loadConfig, loadProject, CONFIG_FILE } from "../project.ts";
import { messageOf } from "./build.ts";
import { parseTargets } from "./init.ts";
import { readOpenApiFile } from "./import-openapi.ts";
import { runSuite } from "./test.ts";
import { renderReport, TRY_SCHEMA_VERSION, type Diagnostic, type ImportReport, type StepReport, type TargetReport, type TryReport } from "./try-report.ts";

const EXIT_USAGE = 2;
const DEFAULT_TARGETS: readonly InitTarget[] = ["typescript"];
const WORKSPACE_PLACEHOLDER = "<workspace>";

export interface TryOptions {
  /** Comma-separated languages (`--targets`); the project's configured targets, or TypeScript, when absent. */
  readonly targets?: string | undefined;
  readonly json: boolean;
  /** Also fail when a runtime version a target is tested on is not installed here. */
  readonly strict: boolean;
}

/** Replaces the workspace path, which differs on every run, in a message. */
type Scrub = (text: string) => string;

function scrubber(root: string): Scrub {
  const names = [...new Set([root, realpathSync(root)])];
  return (text) => names.reduce((result, name) => result.split(name).join(WORKSPACE_PLACEHOLDER), text);
}

const error = (message: string): Diagnostic => ({ severity: "error", message });
const failure = (diagnostics: readonly Diagnostic[]): StepReport => ({ status: "fail", diagnostics });
const SKIPPED: StepReport = { status: "skipped", diagnostics: [] };

/** The languages to try: the requested ones, else those of the project in the current directory, else TypeScript. */
async function languagesOf(requested: string | undefined, cwd: string): Promise<readonly InitTarget[] | string> {
  if (requested !== undefined) {
    const parsed = parseTargets(requested);
    return parsed.ok ? parsed.targets : parsed.message;
  }
  if (!existsSync(join(cwd, CONFIG_FILE))) return DEFAULT_TARGETS;
  try {
    const configured = Object.keys((await loadConfig(cwd)).targets);
    const known = INIT_TARGETS.filter((language) => configured.includes(language));
    return known.length === 0 ? DEFAULT_TARGETS : known;
  } catch (cause: unknown) {
    return `${CONFIG_FILE} in ${cwd} could not be read: ${messageOf(cause)}`;
  }
}

/** One scratch SDK project per language, all holding the same imported definition. */
function scaffold(root: string, language: InitTarget, definition: string): string {
  const dir = join(root, language);
  for (const [path, text] of templateFiles({ targets: [language], empty: true })) {
    if (path !== CONFIG_FILE && path !== "sdk/index.ts") continue;
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), path === CONFIG_FILE ? text : definition);
  }
  return dir;
}

async function importStep(file: string, io: Io, root: string, scrub: Scrub, languages: readonly InitTarget[]): Promise<{ report: ImportReport; dirs: ReadonlyMap<InitTarget, string> }> {
  const none = new Map<InitTarget, string>();
  const read = readOpenApiFile(file, io.cwd);
  if (!read.ok) return { report: { ok: false, counts: null, diagnostics: [error(read.message)] }, dirs: none };
  let imported: ReturnType<typeof importOpenApi>;
  try {
    imported = importOpenApi(read.document);
  } catch (cause: unknown) {
    return { report: { ok: false, counts: null, diagnostics: [error(messageOf(cause))] }, dirs: none };
  }
  const warnings = imported.warnings.map((message): Diagnostic => ({ severity: "warning", message }));
  const dirs = new Map(languages.map((language) => [language, scaffold(root, language, imported.source)] as const));
  try {
    const { ir } = extract((await loadProject(dirs.get(languages[0] as InitTarget) as string)).definition);
    const models = ir.types.filter((named) => named.type.kind === "object").length;
    return { report: { ok: true, counts: { operations: ir.operations.length, models, otherTypes: ir.types.length - models }, diagnostics: warnings }, dirs };
  } catch (cause: unknown) {
    return { report: { ok: false, counts: null, diagnostics: [error(`the imported definition does not build: ${scrub(messageOf(cause))}`), ...warnings] }, dirs: none };
  }
}

/** Where `sdkloom test` stops naming problems and starts printing its result matrix. */
const MATRIX_HEADING = "schema round-trip";

/** The problems a failed run named: its output up to the result matrix, without the progress lines. */
function problemsIn(lines: readonly string[]): string[] {
  const end = lines.indexOf(MATRIX_HEADING);
  return (end < 0 ? lines : lines.slice(0, end)).filter((line) => line.trim() !== "" && !line.startsWith("built "));
}

/** Builds one language in its scratch project, then runs the generated SDK through the scenario and schema round-trip checks. */
async function targetStep(language: InitTarget, dir: string, strict: boolean, scrub: Scrub): Promise<TargetReport> {
  const lines: string[] = [];
  const captured: Io = { cwd: dir, out: (line) => lines.push(line), err: (line) => lines.push(line) };
  let runtimes: ReturnType<typeof runtimesFor>;
  try {
    runtimes = buildInMemory(await loadProject(dir)).targets.flatMap((target) => runtimesFor(target.language, target.name, target.profile));
  } catch (cause: unknown) {
    return { language, ok: false, build: failure([error(scrub(messageOf(cause)))]), test: SKIPPED };
  }
  const build: StepReport = { status: "pass", diagnostics: [] };
  if (installed(runtimes).length === 0) {
    const hint = runtimes.find((runtime) => runtime.command === undefined)?.hint ?? "";
    const test: StepReport = { status: "not-run", diagnostics: [{ severity: "info", message: `no ${language} runtime is installed here; ${hint}` }] };
    return { language, ok: !strict, build, test };
  }
  try {
    const passed = await runSuite(captured, { scenariosDir: "scenarios", testsDir: "tests", full: true, strict });
    if (passed) return { language, ok: true, build, test: { status: "pass", diagnostics: [] } };
    const problems = problemsIn(lines).map((line) => error(scrub(line)));
    return { language, ok: false, build, test: failure(problems.length > 0 ? problems : [error("the generated SDK failed its checks")]) };
  } catch (cause: unknown) {
    return { language, ok: false, build, test: failure([error(scrub(messageOf(cause)))]) };
  }
}

async function trial(file: string, languages: readonly InitTarget[], options: TryOptions, io: Io, root: string): Promise<TryReport> {
  const scrub = scrubber(root);
  const { report, dirs } = await importStep(file, io, root, scrub, languages);
  const targets: TargetReport[] = [];
  for (const language of languages) {
    const dir = dirs.get(language);
    targets.push(dir === undefined ? { language, ok: false, build: SKIPPED, test: SKIPPED } : await targetStep(language, dir, options.strict, scrub));
  }
  return { schemaVersion: TRY_SCHEMA_VERSION, command: "try", input: file, ok: report.ok && targets.every((target) => target.ok), import: report, targets };
}

export async function tryCommand(file: string | undefined, options: TryOptions, io: Io): Promise<number> {
  if (file === undefined) {
    io.err("usage: sdkloom try <openapi-file> [--targets <list>] [--strict] [--json]");
    return EXIT_USAGE;
  }
  const languages = await languagesOf(options.targets, io.cwd);
  if (typeof languages === "string") {
    io.err(languages);
    return EXIT_USAGE;
  }
  const root = mkdtempSync(join(tmpdir(), "sdkloom-try-"));
  let report: TryReport;
  try {
    report = await trial(file, languages, options, io, root);
  } finally {
    rmSync(root, { recursive: true, force: true });
    releaseContainerRoot();
  }
  (options.json ? [JSON.stringify(report, null, 2)] : renderReport(report)).forEach((line) => io.out(line));
  return report.ok ? 0 : 1;
}
