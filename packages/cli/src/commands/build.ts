// sdkloom build [--check] [--json]

import { buildInMemory, checkBuild, writeBuild, type BuildResult } from "../build.ts";
import { plural, type Io } from "../io.ts";
import { loadProject } from "../project.ts";

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function reportBuilt(result: BuildResult, io: Io): void {
  result.targets.forEach((target) => io.out(`built ${target.outDir} (${plural(target.files.size, "file")})`));
}

const targetsOf = (result: BuildResult): { name: string; language: string; outDir: string; files: number }[] =>
  result.targets.map((target) => ({ name: target.name, language: target.language, outDir: target.outDir, files: target.files.size }));

/** `--json`: one document on stdout, also when the build fails; the exit code says the same as `ok`. */
export async function buildCommand(io: Io, check: boolean, json = false): Promise<number> {
  try {
    const result = buildInMemory(await loadProject(io.cwd, io.config));
    if (check) {
      const issues = checkBuild(io.cwd, result);
      if (json) io.out(JSON.stringify({ command: "build", check: true, ok: issues.length === 0, issues, targets: targetsOf(result) }, null, 2));
      else {
        issues.forEach((line) => io.out(line));
        io.out(issues.length === 0 ? "build is up to date" : `build check failed: ${plural(issues.length, "issue")}`);
      }
      return issues.length === 0 ? 0 : 1;
    }
    writeBuild(io.cwd, result);
    if (json) io.out(JSON.stringify({ command: "build", check: false, ok: true, issues: [], targets: targetsOf(result) }, null, 2));
    else reportBuilt(result, io);
    return 0;
  } catch (error: unknown) {
    if (json) io.out(JSON.stringify({ command: "build", check, ok: false, error: messageOf(error) }, null, 2));
    else io.err(messageOf(error));
    return 1;
  }
}
