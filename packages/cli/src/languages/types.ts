// What sdkloom needs to know about one target language. Everything language-specific lives in a module implementing
// this interface (languages/<language>.ts); build, test, doctor and publish only go through it.

import type { Artifact, PackageMetadata } from "@sdkloom/packager";
import type { Ir } from "@sdkloom/ir";
import type { Io } from "../io.ts";
import type { Language, TargetBuild } from "../kits.ts";
import type { Project } from "../project.ts";
import type { Upload } from "../registries.ts";
import type { InstalledRuntime, Runtime } from "../runtimes.ts";
import type { CallOutcome, Observation, Scenario } from "../scenarios.ts";
import type { SchemaSample } from "../schema.ts";

/** How to find, recognise and containerise the language's tool (python, java, node, go, cargo, dotnet). */
export interface ToolchainSpec {
  /** Prefix of the variables that name a toolchain per version, e.g. "SDKLOOM_PYTHON" → SDKLOOM_PYTHON_3_8. */
  readonly variable: string;
  /** Arguments that make the tool print its version. */
  readonly versionArgs: readonly string[];
  /** The version the tool printed, e.g. "3.8.20". */
  parseVersion(output: string): string | undefined;
  /** For a tool that hosts several versions at once (dotnet --list-sdks): every version it printed. */
  parseVersions?(output: string): readonly string[];
  /** Places to look for the wanted version, in order: executables or installation directories. */
  candidates(version: string): readonly string[];
  /** The executable to run for a candidate, e.g. <JDK home>/bin/java. */
  executable(candidate: string): string;
  /** The command when the kit lists no versions to test. */
  readonly fallback: string;
  /** The official image that runs the version in a container, and the tool's name inside it. */
  image(version: string): string;
  readonly tool: string;
}

/** Temporary directories of one `sdkloom test` run, with results computed once (a compiled SDK, say). */
export interface Workspace {
  readonly path: (name: string) => string;
  readonly once: <T>(key: string, make: () => T) => T;
}

export interface BuildContext {
  readonly project: Project;
  readonly ir: Ir;
  readonly middlewareSources: ReadonlyMap<string, string>;
  readonly logicSources: ReadonlyMap<string, string>;
}

/** One matrix column: a target on one installed runtime version. */
export interface ColumnContext {
  readonly root: string;
  readonly target: TargetBuild;
  readonly runtime: InstalledRuntime;
  readonly ir: Ir;
  readonly ws: Workspace;
  readonly io: Io;
  /** "async": run the scenarios through the target's async client instead of the blocking one. */
  readonly mode?: "async";
}

/** The author's tests of one target, on every runtime version of that target. */
export interface SuiteContext {
  readonly root: string;
  /** The tests directory, e.g. "tests". */
  readonly dir: string;
  readonly ir: Ir;
  readonly target: TargetBuild;
  /** This target's runtimes, installed or not. */
  readonly runtimes: readonly Runtime[];
  readonly ws: Workspace;
  readonly io: Io;
}

export interface Packaged {
  readonly target: TargetBuild;
  readonly artifact: Artifact;
  readonly upload: Upload;
  /** The registry name, e.g. "@acme/payments" or "com.acme:payments". */
  readonly name: string;
  /** Package URL for the SBOM. */
  readonly purl: string;
}

export interface LanguageModule {
  readonly language: Language;
  readonly toolchain: ToolchainSpec;
  /** The default target and its variants, when the config has this language. */
  build(context: BuildContext): readonly TargetBuild[];
  observe(column: ColumnContext, scenarios: readonly Scenario[]): Map<string, Observation>;
  roundTrip(column: ColumnContext, samples: readonly SchemaSample[]): Map<string, CallOutcome>;
  /** Native and transpiled author tests; returns whether all passed. */
  authorTests(suite: SuiteContext): boolean;
  /** Matches the author's native test files (for the API coverage report). */
  readonly testFile: RegExp;
  pack(project: Project, target: TargetBuild, metadata: PackageMetadata, workspace: string): Packaged;
}
