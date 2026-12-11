// Entry point of the sdkloom CLI, kept free of process globals so it can be tested.

import { statSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs, type ParsedArgs } from "node:util";
import { adapterCommand } from "./commands/adapter.ts";
import { contractsCommand, mcpCommand } from "./commands/agents.ts";
import { buildCommand } from "./commands/build.ts";
import { compareCommand } from "./commands/compare.ts";
import { conformanceCheck } from "./commands/conformance-check.ts";
import { conformanceRun } from "./commands/conformance-run.ts";
import { diffCommand } from "./commands/diff.ts";
import { docsCommand } from "./commands/docs.ts";
import { publishCommand } from "./commands/publish.ts";
import { contractCommand } from "./commands/contract.ts";
import { importOpenApiCommand } from "./commands/import-openapi.ts";
import { initCommand } from "./commands/init.ts";
import { policyCheckCommand } from "./commands/policy.ts";
import { kitCheck, kitSources } from "./commands/kit-check.ts";
import { kitInit, kitReady } from "./commands/kit-scaffold.ts";
import { recipeAdd, recipeList } from "./commands/recipe.ts";
import { recordCommand } from "./commands/record.ts";
import { ciCommand, releaseCommand } from "./commands/release.ts";
import { serveCommand } from "./commands/serve.ts";
import { specCheck } from "./commands/spec-check.ts";
import { testCommand } from "./commands/test.ts";
import { tryCommand } from "./commands/try.ts";
import { doctorCommand } from "./commands/doctor.ts";
import { variantsCommand } from "./commands/variants.ts";
import { verifyCommand } from "./commands/verify.ts";
import { versionCommand } from "./commands/version.ts";
import { DEFAULT_DEBOUNCE_MS, watchCommand } from "./commands/watch.ts";
import { workspaceCommand } from "./commands/workspace.ts";
import type { Io } from "./io.ts";
import { SDKLOOM_VERSION } from "./kits.ts";
import { runInWorkspace } from "./workspace-run.ts";
import type { Bump } from "@sdkloom/differ";

export type { Io } from "./io.ts";

const USAGE = [
  "Usage: sdkloom <command>",
  "",
  "Commands:",
  "  init [--targets <list>] [--empty] [--template <name>] [--logic-only]",
  "                                               Create an SDK project here; --targets typescript,python,java,go,rust,csharp",
  "                                               picks the languages (default: typescript); --empty skips the sample scenario and test;",
  "                                               --template crud|paginated|webhooks|resilient starts from a common API shape and copies",
  "                                               the recipes it uses into sdk/recipes (recipe list --json names them all);",
  "                                               --logic-only starts a package of pure functions and models with no HTTP operations",
  "  build [--check] [--json]                     Generate the SDK; --check verifies without writing; --json prints the result as one",
  "                                               document. Files named in .sdkloomignore (project root or output directory) are kept",
  "                                               across builds and ignored by --check",
  "  test [--strict] [--container] [--gate <file>] [--json]",
  "                                               Build, run scenarios and your tests on every tested version; --gate holds the run to",
  "                                               a release-gate policy (sdkloom.gate.json): every target, runtime version, scenario",
  "                                               and test must run with zero skips, or it exits 1; --json prints the gate report",
  "  watch [--test] [--json] [--debounce <ms>]   Build again on every saved change (debounced, default 200 ms); --test also runs",
  "                                               scenarios and tests; --json prints one event per line; Ctrl-C stops",
  "  try <openapi-file> [--targets <list>] [--strict] [--json]",
  "                                               See whether sdkloom can build a useful SDK from an OpenAPI 3.x document (JSON): imports,",
  "                                               builds and tests it in a temporary workspace and reports per language; changes nothing here;",
  "                                               --strict also fails when a tested runtime version is not installed; --json prints the report",
  "  verify [--container] [--json]                Every check before a release: build, tests, version, packages (the gate, when",
  "                                               sdkloom.gate.json exists; the organization policy, when one applies)",
  "  policy check [<dir>...] [--policy <file>] [--ci] [--require-approvals] [--approvals <file>] [--json] [--out <file>]",
  "                                               Hold projects to the organization policy (sdkloom.policy.json, found in the project or a",
  "                                               parent directory, or named by --policy or $SDKLOOM_POLICY): approved licenses, package",
  "                                               naming, runtime baselines, API versioning, generated-code provenance and release",
  "                                               approvals. A local run reports SBOMs and approvals as advisory; --ci enforces them and",
  "                                               --require-approvals enforces approvals alone; --json prints the audit report, --out saves it",
  "  doctor [--json]                              Supported versions, runtimes found here, end-of-life notes",
  "  docs coverage [--json] [--min <percent>]     Documentation and example coverage per language: doc comments of operations,",
  "                                               models, errors and logic; README install and first-call guidance; which",
  "                                               operations the examples show; agent guidance (docs: { agents: true }); --min",
  "                                               fails below that percent of documented API",
  "  variants <language>                          Packages for older versions a language kit offers",
  "  diff [--against <git ref> | --baseline <api.json>] [--behavior] [--fail-on <bump>] [--json | --sarif]",
  "                                               API changes since the last release, per language; --behavior also runs",
  "                                               that release's scenarios and tests; --fail-on major|minor|patch exits 1",
  "                                               when they need that release or a larger one; --json and --sarif print",
  "                                               the changes for scripts and code scanners",
  "  compare <language> <path> [--strict]         Compare an existing SDK's public methods with the generated one:",
  "                                               missing, renamed and new methods; --strict exits 1 if the old SDK has any missing",
  "  version [--bump <kind>] [--date YYYY-MM-DD]  Set the next version, write CHANGELOG and migration guide",
  "  release check [--json]                       Release blockers with their fixes, readiness evidence, what each registry",
  "                                               has of this version (a half-done release names the command that finishes",
  "                                               it) and an honest provenance report; builds no package; exits 1 on a blocker",
  "  ci github [--provenance] [--out <file>] [--check] [--force]",
  "                                               Write a GitHub Actions release workflow that runs verify and publish on your",
  "                                               runners (.github/workflows/sdkloom-release.yml); --provenance attests dist/",
  "                                               with the job's OIDC identity; --check compares instead of writing",
  "  publish [--dry-run] [--yes] [--target <language>]",
  "                                               Package every SDK with an SBOM into dist/ and upload it; --target (repeatable)",
  "                                               limits it to a language or target, e.g. to finish a release that failed half-way;",
  "                                               dist/publish-state.json records what each registry accepted",
  "  record <operation> [--args <json>] [--config <json>] [--config-file <file>] [--base-url <url>] [--keep <list>] [--redact <list>]",
  "                                               Call the real API once and save the answer as a scenario;",
  "                                               --config-file keeps credentials out of shell history and `ps` (\"-\" reads stdin),",
  "                                               as does the SDKLOOM_CONFIG environment variable; --config <json> does neither;",
  "                                               tokens, cookies and personal data are redacted unless you --keep them:",
  "                                               --keep tokens,cookies,pii,all or a header or field name; --redact adds names",
  "  contract --base-url <url> [--args <json>] [--config <json>] [--config-file <file>] [--strict] [--allow-write <ops>]",
  "           [--openapi <file.json> [--overlay <file>] [--tags <list>] [--operations <list>] [--models <list>]] [--json]",
  "                                               Call every read operation of a real API and check its answers fit the definition;",
  "                                               --strict fails when any read operation was skipped; --allow-write createPet,deletePet",
  "                                               also runs those write operations for real (sandbox only) with --args '{\"createPet\":{\"body\":{...}}}';",
  "                                               --openapi checks an OpenAPI document instead of the project's definition: a drift",
  "                                               check, where fields the API sends beyond the document fail the run; --json prints it",
  "  serve [--port 4010]                          Run a fake API with example data for every operation",
  "  import openapi <file.json> [--out <file>] [--overlay <file>] [--tags <list>] [--operations <list>] [--models <list>]",
  "                 [--strict] [--json] [--diagnostics <file>] [--checklist <file>] [--dry-run] [--force]",
  "                                               Write an sdkloom definition (sdk/index.ts) from an OpenAPI 3.x document;",
  "                                               --overlay keeps your renames, docs and exclusions across re-imports (--force replaces",
  "                                               the earlier import); --tags, --operations or --models keep a subset and only the",
  "                                               schemas it uses; --strict fails when anything is omitted or approximated;",
  "                                               --json, --diagnostics and --checklist report what was; --dry-run writes no definition",
  "  recipe list [--json]                         Show ready-made middleware and the starter templates that use them",
  "  recipe add <name>                            Copy a recipe into sdk/recipes as your own source",
  "  kit check <dir> [--allowed-sources <file>]   Validate a language kit",
  "  kit sources <dir> [--verify]                 List cited pages; --verify fetches them and checks every quote",
  "  kit init <dir> [--language <name>]           Start a community kit: copy kits/template into <dir> under that language",
  "  kit ready <dir> [--json] [--allowed-sources <file>]",
  "                                               How far a contributed kit is from a pull request: layout, kit check and,",
  "                                               inside sdkloom, every place kits/README.md says a language is wired in",
  "  spec check                                   Check requirements against @requirement tags",
  "  conformance check                            Validate the conformance suite",
  "  conformance run [--strict] [--container]     Run the shared cases on every language target; the report names each target",
  "                                               passed, failed, skipped (runtime missing) or unsupported; --strict fails on skips",
  "  adapter rust [ureq|reqwest]                  Write a TLS transport crate into adapters/ so the Rust SDK can call https URLs",
  "                                               (the SDK itself has no dependencies; the adapter is your application's)",
  "  workspace check [--json]                     In a workspace root: every SDK's kind (api, logic-only, models-only), version,",
  "                                               targets and package names, and what is wrong across SDKs (a missing project, a",
  "                                               definition that does not load, two SDKs publishing one package name)",
  "  contracts [--json]                           The commands agents and scripts may call: argv, arguments, JSON output, exit codes",
  "  mcp                                          Serve those contracts as Model Context Protocol tools over stdio in this project",
  "                                               (optional; local tools only: nothing publishes or calls a real API)",
  "  help                                         Show this help",
  "",
  "Global flags: --cwd <dir> runs the command in that directory; --config <file> reads that config file instead of",
  "sdkloom.config.ts (not for record and contract, where --config is the SDK's configuration as JSON); --version or -v",
  "prints the sdkloom version.",
  "",
  "Workspaces: a directory with sdkloom.workspace.json (or .ts) listing several SDK projects plus organization defaults they",
  "inherit. There, build, test, verify, diff and publish run for every SDK, one after the other, and a failure in one SDK does",
  "not stop the others; every line names its SDK and the end lists what failed. Add --sdk <name> (repeatable, or a,b) to run",
  "just those SDKs. --json, --sarif and --baseline need exactly one SDK, so they need --sdk <name> too.",
];

const EXIT_USAGE = 2;

function usageError(message: string, io: Io): number {
  io.err(message);
  USAGE.forEach((line) => io.err(line));
  return EXIT_USAGE;
}

/** `argv` without the flag `name` and its value (`--name value` or `--name=value`). */
function withoutFlag(argv: readonly string[], name: string): readonly string[] {
  const out: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (arg === name) index += 1;
    else if (!arg.startsWith(`${name}=`)) out.push(arg);
  }
  return out;
}

const isDirectory = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

export async function run(argv: readonly string[], callerIo: Io): Promise<number> {
  let io = callerIo;
  let parsed: ParsedArgs;
  try {
    parsed = parseArgs({
      args: argv,
      options: { version: { type: "boolean", short: "v" }, cwd: { type: "string" }, policy: { type: "string" }, ci: { type: "boolean" }, "require-approvals": { type: "boolean" }, approvals: { type: "string" }, gate: { type: "string" }, "allowed-sources": { type: "string" }, check: { type: "boolean" }, port: { type: "string" }, against: { type: "string" }, bump: { type: "string" }, date: { type: "string" }, "dry-run": { type: "boolean" }, behavior: { type: "boolean" }, "fail-on": { type: "string" }, json: { type: "boolean" }, sarif: { type: "boolean" }, baseline: { type: "string" }, verify: { type: "boolean" }, args: { type: "string" }, keep: { type: "string" }, redact: { type: "string" }, config: { type: "string" }, "config-file": { type: "string" }, "base-url": { type: "string" }, yes: { type: "boolean" }, target: { type: "string", multiple: true }, strict: { type: "boolean" }, "allow-write": { type: "string" }, openapi: { type: "string" }, overlay: { type: "string" }, tags: { type: "string" }, operations: { type: "string" }, models: { type: "string" }, diagnostics: { type: "string" }, checklist: { type: "string" }, force: { type: "boolean" }, container: { type: "boolean" }, out: { type: "string" }, targets: { type: "string" }, empty: { type: "boolean" }, template: { type: "string" }, test: { type: "boolean" }, debounce: { type: "string" }, sdk: { type: "string", multiple: true }, min: { type: "string" }, provenance: { type: "boolean" }, "logic-only": { type: "boolean" }, language: { type: "string" } },
      allowPositionals: true,
      strict: true,
    });
  } catch (error: unknown) {
    return usageError(error instanceof Error ? error.message : String(error), io);
  }

  if (parsed.values["version"] === true) {
    io.out(SDKLOOM_VERSION);
    return 0;
  }
  const cwd = parsed.values["cwd"];
  if (typeof cwd === "string") {
    const dir = resolve(io.cwd, cwd);
    if (!isDirectory(dir)) return usageError(`--cwd ${cwd} is not a directory`, io);
    return run(withoutFlag(argv, "--cwd"), { ...io, cwd: dir });
  }

  const [command, subcommand, target] = parsed.positionals;
  // --config names the project's config file; record and contract already use it for the SDK's configuration (JSON).
  const configFile = parsed.values["config"];
  const projectConfig = typeof configFile === "string" && command !== "record" && command !== "contract";
  if (projectConfig) io = { ...io, config: configFile };
  // In a workspace root build, test, verify, diff and publish run for every SDK, or for those named with --sdk.
  const sdks = (Array.isArray(parsed.values["sdk"]) ? (parsed.values["sdk"] as readonly string[]) : []).flatMap((value) => value.split(",")).filter((value) => value !== "");
  const singleSdk = parsed.values.json === true || parsed.values.sarif === true || typeof parsed.values["baseline"] === "string";
  const workspaced = projectConfig ? undefined : await runInWorkspace({ command, argv, sdks, singleSdk }, io, run);
  if (workspaced !== undefined) return workspaced;
  const allowedSources = parsed.values["allowed-sources"];

  switch (command) {
    case undefined:
    case "help":
      USAGE.forEach((line) => io.out(line));
      return 0;
    case "init":
      return initCommand(io, typeof parsed.values["targets"] === "string" ? parsed.values["targets"] : undefined, parsed.values["empty"] === true, typeof parsed.values["template"] === "string" ? parsed.values["template"] : undefined, parsed.values["logic-only"] === true);
    case "watch": {
      const debounce = typeof parsed.values["debounce"] === "string" ? Number(parsed.values["debounce"]) : DEFAULT_DEBOUNCE_MS;
      if (!Number.isInteger(debounce) || debounce < 0) return usageError(`--debounce must be a whole number of milliseconds, not ${String(parsed.values["debounce"])}`, io);
      return watchCommand(io, { test: parsed.values["test"] === true, json: parsed.values.json === true, debounceMs: debounce });
    }
    case "build":
      return buildCommand(io, parsed.values["check"] === true, parsed.values.json === true);
    case "test": {
      const gate = parsed.values["gate"];
      const json = parsed.values.json === true;
      if (json && typeof gate !== "string") return usageError("--json prints the release gate report; pass --gate <file> with it", io);
      return testCommand(io, parsed.values["strict"] === true, parsed.values["container"] === true, typeof gate === "string" ? { policy: gate, json } : undefined);
    }
    case "try":
      return tryCommand(subcommand, { targets: typeof parsed.values["targets"] === "string" ? parsed.values["targets"] : undefined, json: parsed.values.json === true, strict: parsed.values["strict"] === true }, io);
    case "diff": {
      const text = (name: string): string | undefined => (typeof parsed.values[name] === "string" ? (parsed.values[name] as string) : undefined);
      const failOn = text("fail-on");
      if (failOn !== undefined && !["major", "minor", "patch"].includes(failOn)) return usageError(`--fail-on must be major, minor or patch, not ${failOn}`, io);
      const against = text("against");
      const baseline = text("baseline");
      if (against !== undefined && baseline !== undefined) return usageError("--baseline and --against name the same comparison; pass one of them", io);
      const json = parsed.values.json === true;
      const sarif = parsed.values.sarif === true;
      if (json && sarif) return usageError("--json and --sarif are two output formats; pass one of them", io);
      return diffCommand(io, {
        ...(against === undefined ? {} : { against }),
        ...(baseline === undefined ? {} : { baseline }),
        ...(parsed.values.behavior === true ? { behavior: true } : {}),
        ...(failOn === undefined ? {} : { failOn: failOn as Bump }),
        ...(json ? { format: "json" as const } : sarif ? { format: "sarif" as const } : {}),
      });
    }
    case "version":
      return versionCommand(io, typeof parsed.values["bump"] === "string" ? parsed.values["bump"] : undefined, typeof parsed.values["date"] === "string" ? parsed.values["date"] : undefined);
    case "verify":
      return verifyCommand(io, parsed.values["container"] === true, parsed.values.json === true);
    case "doctor":
      return doctorCommand(io, parsed.values.json === true);
    case "release":
      return releaseCommand(subcommand, io, parsed.values.json === true);
    case "ci":
      return ciCommand(subcommand, io, {
        provenance: parsed.values["provenance"] === true,
        check: parsed.values["check"] === true,
        force: parsed.values["force"] === true,
        ...(typeof parsed.values["out"] === "string" ? { out: parsed.values["out"] } : {}),
      });
    case "contracts":
      return contractsCommand(io, parsed.values.json === true);
    case "mcp":
      return mcpCommand(io, run);
    case "workspace":
      return workspaceCommand(subcommand, io, parsed.values.json === true);
    case "docs":
      return docsCommand(subcommand, io, { json: parsed.values.json === true, ...(typeof parsed.values["min"] === "string" ? { min: parsed.values["min"] } : {}) });
    case "variants":
      return variantsCommand(subcommand, io);
    case "publish":
      return publishCommand(io, {
        dryRun: parsed.values["dry-run"] === true,
        yes: parsed.values["yes"] === true,
        targets: (Array.isArray(parsed.values["target"]) ? (parsed.values["target"] as readonly string[]) : []).flatMap((value) => value.split(",")).filter((value) => value !== ""),
      });
    case "contract": {
      const text = (name: string): string | undefined => (typeof parsed.values[name] === "string" ? (parsed.values[name] as string) : undefined);
      return contractCommand(io, {
        args: text("args"),
        config: text("config"),
        configFile: text("config-file"),
        baseUrl: text("base-url"),
        strict: parsed.values["strict"] === true,
        allowWrite: text("allow-write"),
        openapi: text("openapi"),
        overlay: text("overlay"),
        tags: text("tags"),
        operations: text("operations"),
        models: text("models"),
        json: parsed.values.json === true,
      });
    }
    case "compare":
      return compareCommand(subcommand, target, parsed.values["strict"] === true, io);
    case "record": {
      const text = (name: string): string | undefined => (typeof parsed.values[name] === "string" ? (parsed.values[name] as string) : undefined);
      return recordCommand(io, { operation: subcommand, args: text("args"), config: text("config"), configFile: text("config-file"), baseUrl: text("base-url"), keep: text("keep"), redact: text("redact") });
    }
    case "adapter":
      return adapterCommand(subcommand, target, io);
    case "serve":
      return serveCommand(io, typeof parsed.values["port"] === "string" ? parsed.values["port"] : undefined);
    default:
      break;
  }

  switch ([command, subcommand].filter((part) => part !== undefined).join(" ")) {
    case "kit sources":
      return kitSources(target, parsed.values["verify"] === true, io);
    case "kit check":
      return kitCheck(target, typeof allowedSources === "string" ? allowedSources : undefined, io);
    case "kit init":
      return kitInit(target, typeof parsed.values["language"] === "string" ? parsed.values["language"] : undefined, io);
    case "kit ready":
      return kitReady(target, parsed.values.json === true, io, typeof allowedSources === "string" ? allowedSources : undefined);
    case "policy check": {
      const text = (name: string): string | undefined => (typeof parsed.values[name] === "string" ? (parsed.values[name] as string) : undefined);
      const policy = text("policy");
      const approvals = text("approvals");
      const out = text("out");
      return policyCheckCommand(io, {
        dirs: parsed.positionals.slice(2),
        json: parsed.values.json === true,
        ci: parsed.values["ci"] === true,
        requireApprovals: parsed.values["require-approvals"] === true,
        ...(policy === undefined ? {} : { policy }),
        ...(approvals === undefined ? {} : { approvals }),
        ...(out === undefined ? {} : { out }),
      });
    }
    case "spec check":
      return specCheck(io);
    case "conformance check":
      return conformanceCheck(io);
    case "conformance run":
      return conformanceRun(io, { strict: parsed.values["strict"] === true, container: parsed.values["container"] === true });
    case "recipe list":
      return recipeList(io, parsed.values.json === true);
    case "recipe add":
      return recipeAdd(target, io);
    case "import openapi":
    {
      const text = (name: string): string | undefined => (typeof parsed.values[name] === "string" ? (parsed.values[name] as string) : undefined);
      return importOpenApiCommand(
        target,
        {
          out: text("out"),
          overlay: text("overlay"),
          tags: text("tags"),
          operations: text("operations"),
          models: text("models"),
          strict: parsed.values["strict"] === true,
          json: parsed.values.json === true,
          diagnostics: text("diagnostics"),
          checklist: text("checklist"),
          dryRun: parsed.values["dry-run"] === true,
          force: parsed.values["force"] === true,
        },
        io,
      );
    }
    default:
      return usageError(`unknown command: ${[command, subcommand].filter((part) => part !== undefined).join(" ")}`, io);
  }
}
