// sdkloom contracts [--json] — the commands agents and scripts may call, with their arguments, JSON output and exit codes.
// sdkloom mcp — serves those contracts as Model Context Protocol tools over stdio, in the current project directory.

import { CONTRACTS, inputSchema } from "../contracts.ts";
import type { Io } from "../io.ts";
import { SDKLOOM_VERSION } from "../kits.ts";
import { serveMcp, type RunCli } from "../mcp.ts";

export function contractsCommand(io: Io, json: boolean): number {
  if (json) {
    io.out(JSON.stringify({ schemaVersion: 1, sdkloomVersion: SDKLOOM_VERSION, contracts: CONTRACTS.map((contract) => ({ ...contract, inputSchema: inputSchema(contract) })) }, null, 2));
    return 0;
  }
  CONTRACTS.forEach((contract) => {
    io.out(`${contract.tool}: sdkloom ${[...contract.command, ...contract.args.filter((arg) => arg.flag === undefined).map((arg) => `<${arg.name}>`), ...contract.fixed].join(" ")} (${contract.effect}${contract.json ? ", JSON" : ""})`);
    contract.args.filter((arg) => arg.flag !== undefined).forEach((arg) => io.out(`  ${arg.flag} <${arg.type}>  ${arg.description}`));
  });
  return 0;
}

/** Runs until standard input closes. Answers go to `io.out`, one JSON message per line; nothing else is printed there. */
export async function mcpCommand(io: Io, runCli: RunCli, input: AsyncIterable<Uint8Array | string> = process.stdin): Promise<number> {
  await serveMcp(input, io.out, { root: io.cwd, version: SDKLOOM_VERSION, runCli });
  return 0;
}
