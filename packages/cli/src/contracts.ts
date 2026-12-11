// Machine-readable contracts of the sdkloom commands that agents and scripts may call: the exact argv, the arguments
// each accepts with their types, whether the command prints one JSON document, what it may change, and what its exit
// codes mean. `sdkloom contracts --json` prints them; `sdkloom mcp` serves each as a tool. Every contract is local and
// bounded: none publishes, records or calls a real API, so a tool can never upload a release by accident.

import { containedPath } from "./io.ts";

export type ContractEffect = "read-only" | "writes-project";

export interface ContractArg {
  readonly name: string;
  readonly type: "string" | "boolean" | "integer";
  readonly description: string;
  /** The flag the value is passed with (`--min`); a positional argument has none. */
  readonly flag?: string;
  /** A path that must stay inside the project. */
  readonly path?: boolean;
  readonly required?: boolean;
  readonly enum?: readonly string[];
}

export interface CliContract {
  /** Tool name: lower case with underscores. */
  readonly tool: string;
  readonly title: string;
  readonly description: string;
  /** The command words before any positional argument, e.g. ["import", "openapi"]. */
  readonly command: readonly string[];
  /** Flags always passed, after positional arguments, e.g. ["--dry-run", "--json"]. */
  readonly fixed: readonly string[];
  readonly args: readonly ContractArg[];
  /** True when standard output is exactly one JSON document. */
  readonly json: boolean;
  readonly effect: ContractEffect;
  readonly exitCodes: Readonly<Record<string, string>>;
}

const EXIT_CHECK = { "0": "passed", "1": "the check found problems (the output says which)", "2": "usage error" } as const;

export const CONTRACTS: readonly CliContract[] = [
  {
    tool: "build_check",
    title: "Check the generated SDKs are up to date",
    description: "Builds every target in memory and compares it with the files on disk and sdkloom.lock.json; writes nothing.",
    command: ["build"],
    fixed: ["--check", "--json"],
    args: [],
    json: true,
    effect: "read-only",
    exitCodes: EXIT_CHECK,
  },
  {
    tool: "build",
    title: "Generate the SDKs",
    description: "Generates every configured target into its output directory and writes sdkloom.lock.json and api.json.",
    command: ["build"],
    fixed: ["--json"],
    args: [],
    json: true,
    effect: "writes-project",
    exitCodes: { "0": "built", "1": "the definition or config is invalid", "2": "usage error" },
  },
  {
    tool: "docs_coverage",
    title: "Documentation and example coverage",
    description: "Per language: doc comments of operations, models, errors and logic; README install and first-call guidance; example and agent-guide coverage.",
    command: ["docs", "coverage"],
    fixed: ["--json"],
    args: [{ name: "min", type: "integer", flag: "--min", description: "Fail when less than this percent of the public API is documented (0-100)." }],
    json: true,
    effect: "read-only",
    exitCodes: EXIT_CHECK,
  },
  {
    tool: "release_check",
    title: "Release readiness",
    description: "Release blockers with fixes, readiness evidence, per-registry state of this version (half-done releases) and an honest provenance report. Touches no registry.",
    command: ["release", "check"],
    fixed: ["--json"],
    args: [],
    json: true,
    effect: "read-only",
    exitCodes: { "0": "ready (warnings possible)", "1": "at least one blocker", "2": "usage error" },
  },
  {
    tool: "doctor",
    title: "Supported versions and runtimes",
    description: "Every package's supported versions, the runtimes installed here and end-of-life notes. Never fails.",
    command: ["doctor"],
    fixed: ["--json"],
    args: [],
    json: true,
    effect: "read-only",
    exitCodes: { "0": "always" },
  },
  {
    tool: "api_diff",
    title: "API changes since a release",
    description: "Public API changes per language since a git ref (default: the last release tag), with the version bump they need.",
    command: ["diff"],
    fixed: ["--json"],
    args: [
      { name: "against", type: "string", flag: "--against", description: "A git ref to compare with, e.g. v1.2.0." },
      { name: "fail_on", type: "string", flag: "--fail-on", enum: ["major", "minor", "patch"], description: "Exit 1 when the changes need this bump or a larger one." },
    ],
    json: true,
    effect: "read-only",
    exitCodes: { "0": "compared (no bump at or above --fail-on)", "1": "a change needs the --fail-on bump, or the comparison failed", "2": "usage error" },
  },
  {
    tool: "import_openapi_dry_run",
    title: "Preview an OpenAPI import",
    description: "Reads an OpenAPI 3.x JSON document and reports what an import would map, omit or approximate, without writing a definition.",
    command: ["import", "openapi"],
    fixed: ["--dry-run", "--json"],
    args: [
      { name: "file", type: "string", path: true, required: true, description: "The OpenAPI document, relative to the project." },
      { name: "tags", type: "string", flag: "--tags", description: "Comma-separated tags to keep." },
      { name: "operations", type: "string", flag: "--operations", description: "Comma-separated operation ids to keep." },
    ],
    json: true,
    effect: "read-only",
    exitCodes: { "0": "imported cleanly", "1": "the document could not be imported (or --strict problems)", "2": "usage error" },
  },
  {
    tool: "workspace_check",
    title: "Validate a portfolio of SDKs",
    description: "In a workspace root: every SDK's kind, version and package names, and problems across SDKs.",
    command: ["workspace", "check"],
    fixed: ["--json"],
    args: [],
    json: true,
    effect: "read-only",
    exitCodes: EXIT_CHECK,
  },
  {
    tool: "policy_check",
    title: "Organization policy",
    description: "Holds the project to the organization policy (licenses, naming, runtimes, versioning, provenance, approvals), the local way.",
    command: ["policy", "check"],
    fixed: ["--json"],
    args: [],
    json: true,
    effect: "read-only",
    exitCodes: EXIT_CHECK,
  },
  {
    tool: "ci_workflow_check",
    title: "Compare the release workflow",
    description: "Compares .github/workflows/sdkloom-release.yml with what `sdkloom ci github` would write.",
    command: ["ci", "github"],
    fixed: ["--check"],
    args: [{ name: "provenance", type: "boolean", flag: "--provenance", description: "Compare with the workflow that attests artifacts." }],
    json: false,
    effect: "read-only",
    exitCodes: { "0": "up to date", "1": "missing or different", "2": "usage error" },
  },
  {
    tool: "kit_ready",
    title: "Community kit readiness",
    description: "Layout, kit check and wiring checklist of a language kit directory.",
    command: ["kit", "ready"],
    fixed: ["--json"],
    args: [{ name: "dir", type: "string", path: true, required: true, description: "The kit directory, relative to the project." }],
    json: true,
    effect: "read-only",
    exitCodes: { "0": "ready", "1": "not ready", "2": "usage error" },
  },
];

/** The JSON Schema of a contract's arguments, as MCP tools declare it. */
export function inputSchema(contract: CliContract): Record<string, unknown> {
  const properties = Object.fromEntries(
    contract.args.map((arg) => [
      arg.name,
      {
        type: arg.type,
        description: arg.description,
        ...(arg.enum === undefined ? {} : { enum: arg.enum }),
        ...(arg.type === "integer" ? { minimum: 0, maximum: 100 } : {}),
      },
    ]),
  );
  const required = contract.args.filter((arg) => arg.required === true).map((arg) => arg.name);
  return { type: "object", properties, ...(required.length === 0 ? {} : { required }), additionalProperties: false };
}

export type ArgvResult = { readonly ok: true; readonly argv: readonly string[] } | { readonly ok: false; readonly message: string };

/**
 * The argv for a call of `contract` with `input`, or why the input is refused: unknown or mistyped arguments, values
 * that would read as flags, and paths that leave `root` are all refused, so a tool call runs exactly the contract.
 */
export function argvFor(contract: CliContract, input: unknown, root: string): ArgvResult {
  const values = input === undefined || input === null ? {} : input;
  if (typeof values !== "object" || Array.isArray(values)) return { ok: false, message: "arguments must be an object" };
  const given = values as Record<string, unknown>;
  const unknown = Object.keys(given).filter((key) => !contract.args.some((arg) => arg.name === key));
  if (unknown.length > 0) return { ok: false, message: `unknown argument${unknown.length === 1 ? "" : "s"}: ${unknown.join(", ")}` };
  const positional: string[] = [];
  const flags: string[] = [];
  for (const arg of contract.args) {
    const value = given[arg.name];
    if (value === undefined) {
      if (arg.required === true) return { ok: false, message: `${arg.name} is required` };
      continue;
    }
    if (arg.type === "boolean") {
      if (typeof value !== "boolean") return { ok: false, message: `${arg.name} must be a boolean` };
      if (value && arg.flag !== undefined) flags.push(arg.flag);
      continue;
    }
    if (arg.type === "integer") {
      if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 100) return { ok: false, message: `${arg.name} must be a whole number from 0 to 100` };
      if (arg.flag !== undefined) flags.push(arg.flag, String(value));
      continue;
    }
    if (typeof value !== "string" || value === "" || value.startsWith("-") || value.includes("\0")) return { ok: false, message: `${arg.name} must be a non-empty string that does not start with "-"` };
    if (arg.enum !== undefined && !arg.enum.includes(value)) return { ok: false, message: `${arg.name} must be one of ${arg.enum.join(", ")}` };
    if (arg.path === true) {
      try {
        containedPath(root, value, arg.name);
      } catch (error: unknown) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) };
      }
    }
    if (arg.flag === undefined) positional.push(value);
    else flags.push(arg.flag, value);
  }
  return { ok: true, argv: [...contract.command, ...positional, ...contract.fixed, ...flags] };
}
