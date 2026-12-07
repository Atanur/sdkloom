// sdkloom policy check [<dir>...] — holds SDK projects to the organization's policy (sdkloom.policy.json): approved
// licenses, package naming, supported runtime baselines, API versioning, the provenance of the generated code and
// release approvals. One policy, defined once, applies to every project named; a developer runs it locally in a second
// (nothing is published, no approvers are needed), and CI runs it with --ci and keeps the machine-readable report.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { toPosix, type Io } from "../io.ts";
import { findPolicyFile, loadOrgPolicy, POLICY_FILE } from "../policy.ts";
import { gatherFacts } from "../policy-facts.ts";
import { evaluatePolicy, renderPolicyJson, renderPolicySummary } from "../policy-rules.ts";
import { messageOf } from "./build.ts";

export interface PolicyOptions {
  /** A policy file instead of the one $SDKLOOM_POLICY or the nearest sdkloom.policy.json names. */
  readonly policy?: string;
  /** The project directories to check; none means the current directory. */
  readonly dirs: readonly string[];
  /** Print the report as JSON on stdout instead of the summary. */
  readonly json: boolean;
  /** Also write the JSON report to this file (a CI artifact). */
  readonly out?: string;
  /** Enforce everything, release approvals and SBOMs included. */
  readonly ci: boolean;
  /** Enforce release approvals without the rest of CI. */
  readonly requireApprovals: boolean;
  /** An approvals file for every project, instead of <project>/sdkloom.approvals.json. */
  readonly approvals?: string;
}

/** True when a policy applies to the project here (`sdkloom verify` then checks it, locally). */
export function hasPolicy(cwd: string): boolean {
  return findPolicyFile(cwd, ".", undefined) !== undefined;
}

export async function policyCheckCommand(io: Io, options: PolicyOptions): Promise<number> {
  const dirs = options.dirs.length === 0 ? ["."] : [...new Set(options.dirs)];
  try {
    const policyPath = findPolicyFile(io.cwd, dirs[0] ?? ".", options.policy);
    if (policyPath === undefined) {
      io.err(`no organization policy: pass --policy <file>, set SDKLOOM_POLICY, or add ${POLICY_FILE} to the project or a parent directory`);
      return 1;
    }
    const source = toPosix(relative(io.cwd, policyPath)) || POLICY_FILE;
    const loaded = loadOrgPolicy(policyPath, source);
    const facts = [];
    // One project at a time: loading a definition imports modules, which must not interleave.
    for (const dir of dirs) facts.push(await gatherFacts(dir, { cwd: io.cwd, ...(options.approvals === undefined ? {} : { approvals: options.approvals }) }));
    const report = evaluatePolicy(loaded.policy, facts, { mode: options.ci ? "ci" : "local", requireApprovals: options.requireApprovals, source, sha256: loaded.sha256 });

    const json = renderPolicyJson(report);
    if (options.out !== undefined) {
      const outPath = resolve(io.cwd, options.out);
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, `${json}\n`);
    }
    if (options.json) io.out(json);
    else renderPolicySummary(report).forEach((line) => io.out(line));
    return report.ok ? 0 : 1;
  } catch (error: unknown) {
    io.err(messageOf(error));
    return 1;
  }
}
