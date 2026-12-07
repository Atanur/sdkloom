// sdkloom.workspace.json / sdkloom.workspace.ts: a root manifest for a portfolio of SDK projects.

import type { PublishMetadata, SdkloomConfig, Targets } from "./config.ts";

/**
 * Target settings that may be partial: an organization default such as `{ typescript: { package: "@acme/{name}" } }` is
 * completed by each SDK. `null` removes a target the workspace defaults would otherwise give the SDK.
 */
export type TargetOverrides = { readonly [Language in keyof Targets]?: Partial<NonNullable<Targets[Language]>> | null };

/** Settings shared by SDKs; every SDK inherits them and overrides them in its own sdkloom.config.ts or manifest entry. */
export interface WorkspaceSettings {
  /** Module whose default export is the sdk() definition, relative to each SDK's directory. */
  readonly source?: string;
  readonly targets?: TargetOverrides;
  readonly tests?: string;
  readonly scenarios?: string;
  readonly publish?: PublishMetadata;
  /** Release-gate policy (the sdkloom.gate.json format) every release must meet; a path relative to the workspace root. */
  readonly gate?: string;
}

/** One SDK of the workspace. The fields besides `root` override the workspace defaults for this SDK alone. */
export interface WorkspaceSdk extends WorkspaceSettings {
  /** The SDK's directory, relative to the manifest. It holds the SDK's own sdkloom.config.ts. */
  readonly root: string;
  /** Version written into the SDK's packages. Usually kept in the SDK's sdkloom.config.ts. */
  readonly version?: SdkloomConfig["version"];
}

export interface WorkspaceConfig {
  /**
   * Organization defaults. Strings may use `{name}`, which becomes the SDK's name in `sdks`, so one default names every
   * package: `{ typescript: { package: "@acme/{name}-sdk" } }`.
   */
  readonly defaults?: WorkspaceSettings;
  /** SDK name → SDK. Independent SDKs: each has its own source, version, targets and release settings. */
  readonly sdks: Readonly<Record<string, WorkspaceSdk>>;
}

export function defineWorkspace(config: WorkspaceConfig): WorkspaceConfig {
  return config;
}
