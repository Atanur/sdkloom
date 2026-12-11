// sdkloom docs coverage [--json] [--min <percent>] — how well the generated SDKs document themselves, per target: the
// API's doc comments, README install and first-call guidance, which operations the compiled examples show, and the
// agent guidance. Builds in memory and writes nothing. --min fails when doc coverage is below the given percent.

import { buildInMemory } from "../build.ts";
import { docsReport, formatDocsReport } from "../docs-report.ts";
import type { Io } from "../io.ts";
import { loadProject } from "../project.ts";
import { messageOf } from "./build.ts";

export interface DocsOptions {
  readonly json: boolean;
  /** Fail (exit 1) when the API's documentation coverage is below this whole percent. */
  readonly min?: string;
}

export async function docsCommand(subcommand: string | undefined, io: Io, options: DocsOptions): Promise<number> {
  if (subcommand !== "coverage") {
    io.err(`usage: sdkloom docs coverage [--json] [--min <percent>]${subcommand === undefined ? "" : ` (unknown: docs ${subcommand})`}`);
    return 2;
  }
  const min = options.min === undefined ? undefined : Number(options.min);
  if (min !== undefined && (!Number.isInteger(min) || min < 0 || min > 100)) {
    io.err(`--min must be a whole percent from 0 to 100, not ${options.min}`);
    return 2;
  }
  try {
    const project = await loadProject(io.cwd, io.config);
    const { ir, targets } = buildInMemory(project);
    const report = docsReport(ir, targets);
    const below = min !== undefined && report.coverage.percent < min;
    if (options.json) io.out(JSON.stringify({ command: "docs coverage", ok: !below, ...(min === undefined ? {} : { min }), ...report }, null, 2));
    else {
      formatDocsReport(report).forEach((line) => io.out(line));
      if (below) io.err(`documentation coverage ${report.coverage.percent}% is below --min ${min}%`);
    }
    return below ? 1 : 0;
  } catch (error: unknown) {
    io.err(messageOf(error));
    return 1;
  }
}
