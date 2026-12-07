// sdkloom verify — every check an SDK author runs before a release, in one command: the build is reproducible, every
// scenario and test passes in every language, an API change since the released version comes with a new version, and
// every target packages for its registry, and, when an organization policy applies, the project meets it (checked the
// local way: SBOMs and release approvals only advise until CI runs `sdkloom policy check --ci`).

import { existsSync } from "node:fs";
import { join } from "node:path";
import { GATE_POLICY_FILE } from "../gate.ts";
import { gitHasRef } from "../git.ts";
import type { Io } from "../io.ts";
import { loadConfig, loadProject, releaseTags } from "../project.ts";
import { buildCommand, messageOf } from "./build.ts";
import { compare } from "./diff.ts";
import { hasPolicy, policyCheckCommand } from "./policy.ts";
import { publishCommand } from "./publish.ts";
import { testCommand } from "./test.ts";

interface Step {
  readonly name: string;
  readonly run: () => Promise<number>;
}

/** Fails when the API changed since the tag of the current version: that version is already out. */
async function versionStep(io: Io): Promise<number> {
  try {
    const project = await loadProject(io.cwd);
    const tags = releaseTags(project.config.version, project.workspaceSdk);
    const tag = tags.find((candidate) => gitHasRef(io.cwd, candidate));
    if (tag === undefined) {
      io.out(`${tags[0] ?? ""} is not tagged yet; nothing to compare`);
      return 0;
    }
    const { changes } = await compare(io.cwd, tag);
    if (changes.length === 0) {
      io.out(`no API changes since ${tag}`);
      return 0;
    }
    io.err(`the API changed since ${tag} (${changes.length} change${changes.length === 1 ? "" : "s"}); run sdkloom version before releasing`);
    return 1;
  } catch (error: unknown) {
    io.err(messageOf(error));
    return 1;
  }
}

/** The release-gate policy the project is held to: the one its config (or its workspace) names, else sdkloom.gate.json. */
async function gateOf(io: Io): Promise<{ readonly policy: string; readonly json: boolean } | undefined> {
  // A config that cannot be read is reported by the build step; here it only means there is no gate to look up.
  const named = await loadConfig(io.cwd).then((config) => config.gate, () => undefined);
  if (named !== undefined) return { policy: named, json: false };
  return existsSync(join(io.cwd, GATE_POLICY_FILE)) ? { policy: GATE_POLICY_FILE, json: false } : undefined;
}

/** A project that keeps a release-gate policy is held to it: verify runs the tests under the gate, never without. */
export async function verifyCommand(io: Io, container = false): Promise<number> {
  const gate = await gateOf(io);
  const steps: Step[] = [
    { name: "build --check", run: () => buildCommand(io, true) },
    { name: gate === undefined ? "test" : "test --gate", run: () => testCommand(io, gate !== undefined, container, gate) },
    { name: "version", run: () => versionStep(io) },
    // An organization policy is checked the local way: SBOMs and release approvals only advise until CI runs `policy check --ci`.
    ...(hasPolicy(io.cwd) ? [{ name: "policy check", run: () => policyCheckCommand(io, { dirs: [], json: false, ci: false, requireApprovals: false }) }] : []),
    { name: "publish --dry-run", run: () => publishCommand(io, { dryRun: true, yes: false, targets: [] }) },
  ];
  const results: [string, boolean][] = [];
  for (const step of steps) {
    io.out(`▶ ${step.name}`);
    results.push([step.name, (await step.run()) === 0]);
  }
  io.out("");
  results.forEach(([name, passed]) => io.out(`${passed ? "✓" : "✗"} ${name}`));
  const failed = results.filter(([, passed]) => !passed).length;
  io.out(failed === 0 ? "verify passed" : `verify failed: ${failed} of ${results.length} steps`);
  return failed === 0 ? 0 : 1;
}
