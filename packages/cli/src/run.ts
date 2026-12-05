// Entry point of the sdkloom CLI, kept free of process globals so it can be tested.

import { parseArgs, type ParsedArgs } from "node:util";
import { buildCommand } from "./commands/build.ts";
import { conformanceCheck } from "./commands/conformance-check.ts";
import { initCommand } from "./commands/init.ts";
import { kitCheck } from "./commands/kit-check.ts";
import { recipeAdd, recipeList } from "./commands/recipe.ts";
import { serveCommand } from "./commands/serve.ts";
import { specCheck } from "./commands/spec-check.ts";
import { testCommand } from "./commands/test.ts";
import type { Io } from "./io.ts";

export type { Io } from "./io.ts";

const USAGE = [
  "Usage: sdkloom <command>",
  "",
  "Commands:",
  "  init                                         Create a small SDK project here",
  "  build [--check]                              Generate the SDK; --check verifies without writing",
  "  test                                         Build, run scenarios and run your tests",
  "  serve [--port 4010]                          Run a fake API with example data for every operation",
  "  recipe list                                  Show ready-made middleware",
  "  recipe add <name>                            Copy a recipe into sdk/recipes as your own source",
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

export async function run(argv: readonly string[], io: Io): Promise<number> {
  let parsed: ParsedArgs;
  try {
    parsed = parseArgs({
      args: argv,
      options: { "allowed-sources": { type: "string" }, check: { type: "boolean" }, port: { type: "string" } },
      allowPositionals: true,
      strict: true,
    });
  } catch (error: unknown) {
    return usageError(error instanceof Error ? error.message : String(error), io);
  }

  const [command, subcommand, target] = parsed.positionals;
  const allowedSources = parsed.values["allowed-sources"];

  switch (command) {
    case undefined:
    case "help":
      USAGE.forEach((line) => io.out(line));
      return 0;
    case "init":
      return initCommand(io);
    case "build":
      return buildCommand(io, parsed.values["check"] === true);
    case "test":
      return testCommand(io);
    case "serve":
      return serveCommand(io, typeof parsed.values["port"] === "string" ? parsed.values["port"] : undefined);
    default:
      break;
  }

  switch ([command, subcommand].filter((part) => part !== undefined).join(" ")) {
    case "kit check":
      return kitCheck(target, typeof allowedSources === "string" ? allowedSources : undefined, io);
    case "spec check":
      return specCheck(io);
    case "conformance check":
      return conformanceCheck(io);
    case "recipe list":
      return recipeList(io);
    case "recipe add":
      return recipeAdd(target, io);
    default:
      return usageError(`unknown command: ${[command, subcommand].filter((part) => part !== undefined).join(" ")}`, io);
  }
}
