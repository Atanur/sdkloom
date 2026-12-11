// sdkloom workspace check [--json] — validates a portfolio from its root: the manifest, every SDK's project and
// definition, and the package names across SDKs. Builds in memory only; writes nothing.

import type { Io } from "../io.ts";
import { formatPortfolio, portfolioReport } from "../portfolio.ts";
import { loadWorkspace, WORKSPACE_FILES } from "../workspace.ts";
import { messageOf } from "./build.ts";

export async function workspaceCommand(subcommand: string | undefined, io: Io, json: boolean): Promise<number> {
  if (subcommand !== "check") {
    io.err("usage: sdkloom workspace check [--json]");
    return 2;
  }
  try {
    const workspace = await loadWorkspace(io.cwd);
    if (workspace === undefined) {
      io.err(`no ${WORKSPACE_FILES.join(" or ")} in ${io.cwd}; run this in the workspace root`);
      return 1;
    }
    const report = await portfolioReport(workspace);
    if (json) io.out(JSON.stringify({ command: "workspace check", ...report }, null, 2));
    else formatPortfolio(report).forEach((line) => io.out(line));
    return report.ok ? 0 : 1;
  } catch (error: unknown) {
    io.err(messageOf(error));
    return 1;
  }
}
