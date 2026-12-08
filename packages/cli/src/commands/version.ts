// sdkloom version [--bump major|minor|patch] [--date YYYY-MM-DD] — sets the next version from the API changes, writes
// the CHANGELOG entry (and a migration guide for breaking changes) and rebuilds. Committing and tagging stay with you.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bumpOf, changelogEntry, migrationGuide, nextVersion, type Bump } from "@sdkloom/differ";
import { buildInMemory, writeBuild } from "../build.ts";
import type { Io } from "../io.ts";
import { CONFIG_FILE, configPathOf, loadProject, releaseTags } from "../project.ts";
import { messageOf, reportBuilt } from "./build.ts";
import { compare, reportChanges } from "./diff.ts";

const RANK: Readonly<Record<Bump, number>> = { patch: 0, minor: 1, major: 2 };
const CHANGELOG = "CHANGELOG.md";
const MIGRATIONS = "migrations";

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

export async function versionCommand(io: Io, requested: string | undefined, dateArg: string | undefined): Promise<number> {
  try {
    if (requested !== undefined && !["major", "minor", "patch"].includes(requested)) throw new Error(`--bump must be major, minor or patch, not ${requested}`);
    const date = dateArg ?? today();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`--date must be YYYY-MM-DD, not ${date}`);
    const comparison = await compare(io.cwd, undefined, undefined, io.config);
    reportChanges(comparison, io);
    const needed = bumpOf(comparison.changes, comparison.languages);
    const bump = (requested as Bump | undefined) ?? needed;
    if (RANK[bump] < RANK[needed]) throw new Error(`the API changes need a ${needed} release; --bump ${bump} would hide them`);

    const current = comparison.project.config.version;
    const next = nextVersion(current, bump);
    const configPath = configPathOf(io.cwd, io.config);
    const config = readFileSync(configPath, "utf8");
    const pattern = new RegExp(`(version:\\s*["'])${current.replaceAll(".", "\\.")}(["'])`);
    if (!pattern.test(config)) throw new Error(`could not find version: "${current}" in ${CONFIG_FILE}`);
    writeFileSync(configPath, config.replace(pattern, `$1${next}$2`));

    const changelogPath = join(io.cwd, CHANGELOG);
    const existing = existsSync(changelogPath) ? readFileSync(changelogPath, "utf8").replace(/^# Changelog\n+/, "") : "";
    writeFileSync(changelogPath, `# Changelog\n\n${changelogEntry(next, date, comparison.changes, comparison.languages)}\n${existing}`.replace(/\n+$/, "\n"));
    io.out(`wrote ${CHANGELOG}`);

    if (needed === "major") {
      mkdirSync(join(io.cwd, MIGRATIONS), { recursive: true });
      writeFileSync(join(io.cwd, MIGRATIONS, `${next}.md`), `${migrationGuide(next, comparison.before, comparison.after, comparison.changes, comparison.languages)}\n`.replace(/\n+$/, "\n"));
      io.out(`wrote ${MIGRATIONS}/${next}.md`);
    }
    comparison.changes
      .filter((change) => change.rule === "OPERATION-REMOVED" && change.message.includes("without being deprecated first"))
      .forEach((change) => io.out(`warning: ${change.path} was removed without being deprecated in an earlier release`));

    const result = buildInMemory(await loadProject(io.cwd, io.config));
    writeBuild(io.cwd, result);
    reportBuilt(result, io);
    io.out(`version ${current} → ${next}. Next: commit, then tag ${releaseTags(next, comparison.project.workspaceSdk)[0] ?? `v${next}`}`);
    return 0;
  } catch (error: unknown) {
    io.err(messageOf(error));
    return 1;
  }
}
