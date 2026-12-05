// Entry point of the sdkloom CLI, kept free of process globals so it can be tested.

import { parseArgs, type ParsedArgs } from "node:util";
import { conformanceCheck } from "./commands/conformance-check.ts";
import { kitCheck } from "./commands/kit-check.ts";
import { specCheck } from "./commands/spec-check.ts";
import type { Io } from "./io.ts";

export type { Io } from "./io.ts";

const USAGE = [
  "Usage: sdkloom <command>",
  "",
  "Commands:",
  "  kit check <dir> [--allowed-sources <file>]   Validate a language kit",
  "  spec check                                   Check requirements against @requirement tags",
  "  conformance check                            Validate the conformance suite",
  "  help                                         Show this help",
];

const EXIT_USAGE = 2;

function usageError(message: string, io: Io): number {
  io.err(message);
  USAGE.forEach((line) => io.err(line));
  return EXIT_USAGE;
}

export function run(argv: readonly string[], io: Io): number {
  let parsed: ParsedArgs;
  try {
    parsed = parseArgs({ args: argv, options: { "allowed-sources": { type: "string" } }, allowPositionals: true, strict: true });
  } catch (error: unknown) {
    return usageError(error instanceof Error ? error.message : String(error), io);
  }

  const [command, subcommand, target] = parsed.positionals;
  const allowedSources = parsed.values["allowed-sources"];
  const key = [command, subcommand].filter((part) => part !== undefined).join(" ");

  switch (key) {
    case "":
    case "help":
      USAGE.forEach((line) => io.out(line));
      return 0;
    case "kit check":
      return kitCheck(target, typeof allowedSources === "string" ? allowedSources : undefined, io);
    case "spec check":
      return specCheck(io);
    case "conformance check":
      return conformanceCheck(io);
    default:
      return usageError(`unknown command: ${key}`, io);
  }
}
