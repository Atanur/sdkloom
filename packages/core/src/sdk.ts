// sdk(): the root of a definition.

import type { LogicInfo } from "./logic.ts";
import type { MiddlewareDef } from "./middleware.ts";
import type { OperationDef } from "./operations.ts";
import type { Type } from "./types.ts";
import type { WebhookDef } from "./webhooks.ts";

export interface SdkOptions {
  readonly doc?: string;
  /**
   * Named base URLs, e.g. { production: "https://api.example.com/v1", sandbox: "…" }. Required when there are
   * operations; a logic-only package (`operations: {}`) may leave it out (see LOGIC_ONLY_SERVER).
   */
  readonly servers?: Readonly<Record<string, string>>;
  /** Defaults to the first server. */
  readonly defaultServer?: string;
  /** Middleware applied to every operation, in this order. */
  readonly use?: readonly MiddlewareDef[];
  /** The API's operations; `{}` for a logic-only package (pure functions and models, no HTTP calls). */
  readonly operations: Readonly<Record<string, OperationDef>>;
  /** Requests the API sends to its users; SDKs verify and read them. */
  readonly webhooks?: Readonly<Record<string, WebhookDef>>;
  /**
   * Models and unions the SDK exports even when no operation uses them, such as the shared models of a logic-only
   * package. Models an operation uses are exported without being listed.
   */
  readonly types?: readonly Type<unknown>[];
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
