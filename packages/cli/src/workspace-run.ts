// Runs build, test, verify, diff and publish over the SDKs of a workspace: the SDKs named with --sdk, or all of them.
// Each SDK runs the ordinary command in its own directory, one after the other. A failing SDK never stops the others:
// every line it prints carries its name, and a summary at the end lists what failed.

import { resolve } from "node:path";
import { messageOf } from "./commands/build.ts";
import type { Io } from "./io.ts";
import { loadWorkspace, WorkspaceError, type Member, type Workspace } from "./workspace.ts";

/** The commands that can run over a whole workspace. */
export const WORKSPACE_COMMANDS: readonly string[] = ["build", "test", "verify", "diff", "publish"];

const EXIT_USAGE = 2;
const PATH_FLAGS = ["--baseline", "--gate"];

/** Runs one SDK: the command, with `io.cwd` its directory and every line it prints already tagged with its name. */
export type RunSdk = (io: Io, member: Member) => Promise<number>;

function tagged(io: Io, member: Member): Io {
  const tag = (line: string): string => `[${member.name}] ${line}`.trimEnd();
  return { ...io, cwd: member.root, out: (line) => io.out(tag(line)), err: (line) => io.err(tag(line)) };
}

/** The members named by --sdk (manifest order, duplicates dropped), or all of them; an unknown name is an error. */
export function selectMembers(workspace: Workspace, names: readonly string[]): readonly Member[] {
  const unknown = names.filter((name) => !workspace.members.some((member) => member.name === name));
  if (unknown.length > 0) throw new WorkspaceError(`--sdk ${unknown.join(", ")} is not an SDK of ${workspace.file}; it has: ${workspace.members.map((member) => member.name).join(", ")}`);
  return names.length === 0 ? workspace.members : workspace.members.filter((member) => names.includes(member.name));
}

interface Failure {
  readonly member: Member;
  readonly code: number;
  /** What the SDK printed to stderr: its errors, with the target they concern. */
  readonly errors: readonly string[];
}

/** Runs `command` for every member; returns 0 when all pass, 1 when any failed, 2 for a usage error. */
export async function runMembers(command: string, members: readonly Member[], io: Io, runSdk: RunSdk): Promise<number> {
  const failures: Failure[] = [];
  for (const member of members) {
    io.out(`▶ ${member.name}: ${command}`);
    const errors: string[] = [];
    const sdkIo = tagged({ ...io, err: (line) => (errors.push(line), io.err(line)) }, member);
    let code: number;
    try {
      code = await runSdk(sdkIo, member);
    } catch (error: unknown) {
      sdkIo.err(messageOf(error));
      code = 1;
    }
    // Every SDK would answer a bad flag the same way: say it once.
    if (code === EXIT_USAGE) return EXIT_USAGE;
    if (code !== 0) failures.push({ member, code, errors });
  }
  io.out("");
  members.forEach((member) => io.out(`${failures.some((failure) => failure.member === member) ? "✗" : "✓"} ${member.name}`));
  failures.forEach(({ member, code, errors }) => {
    io.err(`${command} failed for ${member.name} (exit ${code})`);
    errors.forEach((line) => io.err(`  ${line}`));
  });
  io.out(failures.length === 0 ? `workspace ${command} passed: ${members.length} SDK${members.length === 1 ? "" : "s"}` : `workspace ${command} failed: ${failures.length} of ${members.length} SDKs (${failures.map((failure) => failure.member.name).join(", ")})`);
  return failures.length === 0 ? 0 : 1;
}

/** argv for an SDK run: without --sdk, and with the paths a flag names made absolute, as the SDK's directory is not cwd. */
export function forwardedArgs(argv: readonly string[], cwd: string): readonly string[] {
  const out: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    const flag = PATH_FLAGS.find((name) => arg === name || arg.startsWith(`${name}=`));
    if (arg === "--sdk") index += 1;
    else if (arg.startsWith("--sdk=")) continue;
    else if (flag === undefined) out.push(arg);
    else if (arg === flag) out.push(arg, resolve(cwd, argv[(index += 1)] ?? ""));
    else out.push(`${flag}=${resolve(cwd, arg.slice(flag.length + 1))}`);
  }
  return out;
}

export interface WorkspaceRequest {
  readonly command: string | undefined;
  readonly argv: readonly string[];
  /** --sdk values. */
  readonly sdks: readonly string[];
  /** The command prints one document (--json, --sarif) or compares with one file (--baseline): a single SDK's. */
  readonly singleSdk: boolean;
}

/** Runs the command (re-entering the CLI with the SDK's directory as cwd); returns undefined when this is no workspace run. */
export async function runInWorkspace(request: WorkspaceRequest, io: Io, rerun: (argv: readonly string[], io: Io) => Promise<number>): Promise<number | undefined> {
  const { command, sdks } = request;
  const usage = (message: string): number => (io.err(message), EXIT_USAGE);
  try {
    if (command === undefined || !WORKSPACE_COMMANDS.includes(command)) return sdks.length === 0 ? undefined : usage(`--sdk selects an SDK of a workspace for ${WORKSPACE_COMMANDS.join(", ")}`);
    const workspace = await loadWorkspace(io.cwd);
    if (workspace === undefined) return sdks.length === 0 ? undefined : usage(`--sdk needs a workspace: no sdkloom.workspace.json or sdkloom.workspace.ts in ${io.cwd}`);
    const members = selectMembers(workspace, sdks);
    const argv = forwardedArgs(request.argv, io.cwd);
    if (request.singleSdk) {
      if (members.length !== 1) return usage(`${command} with --json, --sarif or --baseline works on one SDK; pick it with --sdk <name> (${workspace.members.map((member) => member.name).join(", ")})`);
      return await rerun(argv, { ...io, cwd: (members[0] as Member).root });
    }
    return await runMembers(command, members, io, (sdkIo) => rerun(argv, sdkIo));
  } catch (error: unknown) {
    io.err(messageOf(error));
    return error instanceof WorkspaceError && error.message.startsWith("--sdk") ? EXIT_USAGE : 1;
  }
}
