// sdkloom build [--check]

import { buildInMemory, checkBuild, writeBuild, type BuildResult } from "../build.ts";
import { plural, type Io } from "../io.ts";
import { loadProject } from "../project.ts";

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function reportBuilt(result: BuildResult, io: Io): void {
  result.targets.forEach((target) => io.out(`built ${target.outDir} (${plural(target.files.size, "file")})`));
}

export async function buildCommand(io: Io, check: boolean): Promise<number> {
  try {
    const result = buildInMemory(await loadProject(io.cwd));
    if (check) {
      const issues = checkBuild(io.cwd, result);
      issues.forEach((line) => io.out(line));
      io.out(issues.length === 0 ? "build is up to date" : `build check failed: ${plural(issues.length, "issue")}`);
      return issues.length === 0 ? 0 : 1;
    }
    writeBuild(io.cwd, result);
    reportBuilt(result, io);
    return 0;
  } catch (error: unknown) {
    io.err(messageOf(error));
    return 1;
  }
}
