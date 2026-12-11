// The portfolio check behind `sdkloom workspace check`: one view of every SDK in a workspace (kind, version, targets
// and package names) and the problems only visible across SDKs: two SDKs claiming one registry name, an SDK directory
// without a project, a definition that does not load. Nothing is built or written.

import { existsSync } from "node:fs";
import { relative } from "node:path";
import { extract } from "@sdkloom/core";
import { packageKind, type PackageKind } from "@sdkloom/ir";
import { buildInMemory } from "./build.ts";
import { messageOf } from "./commands/build.ts";
import { toPosix } from "./io.ts";
import { configPathOf, loadProject } from "./project.ts";
import type { Workspace } from "./workspace.ts";

export interface PortfolioSdk {
  readonly name: string;
  readonly directory: string;
  readonly ok: boolean;
  readonly kind?: PackageKind;
  readonly version?: string;
  /** target name → registry package name */
  readonly packages: Readonly<Record<string, string>>;
  readonly operations: number;
  readonly logic: number;
  readonly error?: string;
}

export interface PortfolioReport {
  readonly workspace: string;
  readonly ok: boolean;
  readonly sdks: readonly PortfolioSdk[];
  /** Problems across SDKs, e.g. a package name two SDKs publish under. */
  readonly problems: readonly string[];
}

async function sdkOf(workspace: Workspace, member: Workspace["members"][number]): Promise<PortfolioSdk> {
  const directory = toPosix(relative(workspace.root, member.root));
  const base = { name: member.name, directory, packages: {}, operations: 0, logic: 0 };
  if (!existsSync(configPathOf(member.root))) return { ...base, ok: false, error: `${directory} has no sdkloom.config.ts; run sdkloom init there` };
  try {
    const project = await loadProject(member.root);
    const { ir } = extract(project.definition);
    const { targets } = buildInMemory(project);
    return {
      ...base,
      ok: true,
      kind: packageKind(ir),
      version: project.config.version,
      packages: Object.fromEntries(targets.map((target) => [target.name, target.packageName])),
      operations: ir.operations.length,
      logic: (ir.logic ?? []).length,
    };
  } catch (error: unknown) {
    return { ...base, ok: false, error: messageOf(error) };
  }
}

/** Package names two SDKs both publish under the same language's registry. */
export function packageClashes(sdks: readonly Pick<PortfolioSdk, "name" | "packages">[]): string[] {
  const owners = new Map<string, string[]>();
  sdks.forEach((sdk) =>
    Object.entries(sdk.packages).forEach(([target, packageName]) => {
      const key = `${target.split("-")[0] ?? target}\u0000${packageName}`;
      owners.set(key, [...(owners.get(key) ?? []), sdk.name]);
    }),
  );
  return [...owners.entries()]
    .filter(([, names]) => new Set(names).size > 1)
    .map(([key, names]) => {
      const [language, packageName] = key.split("\u0000");
      return `${language} package ${packageName} is published by ${[...new Set(names)].join(" and ")}; every SDK needs its own name`;
    });
}

export async function portfolioReport(workspace: Workspace): Promise<PortfolioReport> {
  const sdks: PortfolioSdk[] = [];
  for (const member of workspace.members) sdks.push(await sdkOf(workspace, member));
  const problems = [...sdks.filter((sdk) => sdk.error !== undefined).map((sdk) => `${sdk.name}: ${sdk.error}`), ...packageClashes(sdks.filter((sdk) => sdk.ok))];
  return { workspace: workspace.file, ok: problems.length === 0, sdks, problems };
}

export function formatPortfolio(report: PortfolioReport): string[] {
  return [
    `${report.workspace}: ${report.sdks.length} SDK${report.sdks.length === 1 ? "" : "s"}`,
    ...report.sdks.map((sdk) =>
      sdk.ok
        ? `  ✓ ${sdk.name} (${sdk.directory}) ${sdk.kind} ${sdk.version}: ${sdk.operations} operations, ${sdk.logic} logic functions; ${Object.entries(sdk.packages).map(([target, name]) => `${target} ${name}`).join(", ")}`
        : `  ✗ ${sdk.name} (${sdk.directory})`,
    ),
    ...report.problems.map((problem) => `✗ ${problem}`),
    report.ok ? "workspace check passed" : `workspace check failed: ${report.problems.length} problem${report.problems.length === 1 ? "" : "s"}`,
  ];
}
