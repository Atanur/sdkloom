// sdkloom build [--check]

import { buildInMemory, checkBuild, writeBuild } from "../build.ts";
import { plural, type Io } from "../io.ts";
import { loadProject } from "../project.ts";

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
    io.out(`built ${result.outDir} (${plural(result.files.size, "file")})`);
    return 0;
  } catch (error: unknown) {
    io.err(messageOf(error));
    return 1;
  }
}
