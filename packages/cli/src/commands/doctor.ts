// sdkloom doctor — what each configured package supports, which runtimes are here to test it, and what is known about
// those versions (end of life, TLS). It informs and never fails: old versions stay supported as long as the author wants.

import { buildInMemory, profilesOf, type TargetBuild } from "../build.ts";
import type { Io } from "../io.ts";
import { portabilityReport } from "../portability.ts";
import { loadProject } from "../project.ts";
import { runtimesFor } from "../runtimes.ts";
import { messageOf } from "./build.ts";

function runtimeLine(target: TargetBuild, projectRoot: string): string[] {
  return runtimesFor(target.language, target.name, target.profile, { container: { projectRoot, pull: false } }).map((runtime) => {
    if (runtime.image !== undefined) return `    ${runtime.label}: not installed; sdkloom test --container runs it in ${runtime.image}`;
    if (runtime.command === undefined) return `    ${runtime.label}: not installed; ${runtime.hint}`;
    return `    ${runtime.label}: ${runtime.command.join(" ")}`;
  });
}

function notes(target: TargetBuild): string[] {
  const known = profilesOf(target.language).notes;
  return target.profile.test.flatMap((version) => {
    const note = known.get(version);
    return note === undefined ? [] : [`    ℹ ${target.language}@${version}: ${note.text} (${note.source})`];
  });
}

export async function doctorCommand(io: Io): Promise<number> {
  try {
    const project = await loadProject(io.cwd);
    const result = buildInMemory(project);
    for (const target of result.targets) {
      io.out(`${target.name}: ${target.packageName}, ${target.language} ${target.profile.range}`);
      runtimeLine(target, io.cwd).forEach((line) => io.out(line));
      notes(target).forEach((line) => io.out(line));
      if (target.language === "typescript") portabilityReport(target.files).forEach((line) => io.out(`    ${line}`));
    }
    io.out("doctor only informs; nothing here fails a build or a test");
    return 0;
  } catch (error: unknown) {
    io.err(messageOf(error));
    return 1;
  }
}
