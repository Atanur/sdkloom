// sdk(): the root of a definition.

import type { LogicInfo } from "./logic.ts";
import type { MiddlewareDef } from "./middleware.ts";
import type { OperationDef } from "./operations.ts";
import type { WebhookDef } from "./webhooks.ts";

export interface SdkOptions {
  readonly doc?: string;
  /** Named base URLs, e.g. { production: "https://api.example.com/v1", sandbox: "…" }. */
  readonly servers: Readonly<Record<string, string>>;
  /** Defaults to the first server. */
  readonly defaultServer?: string;
  /** Middleware applied to every operation, in this order. */
  readonly use?: readonly MiddlewareDef[];
  readonly operations: Readonly<Record<string, OperationDef>>;
  /** Requests the API sends to its users; SDKs verify and read them. */
  readonly webhooks?: Readonly<Record<string, WebhookDef>>;
  /** Pure functions the SDK exports, written with logic() and transpiled to every language. */
  readonly logic?: readonly LogicInfo[];
  /**
   * API versions a client can pin, oldest first, sent in `header` on every request; clients default to the newest. An
   * operation's `since` names the first version that has it.
   */
  readonly apiVersions?: { readonly header: string; readonly values: readonly string[] };
}

export interface SdkDef extends SdkOptions {
  readonly kind: "sdk";
  readonly name: string;
}

export function sdk(name: string, options: SdkOptions): SdkDef {
  return { kind: "sdk", name, ...options };
}
