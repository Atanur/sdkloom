// HTTP operations: get(), post(), put(), patch(), del().

import type { HttpMethod, Stability } from "@sdkloom/ir";
import type { MiddlewareDef } from "./middleware.ts";
import type { Fields, Type } from "./types.ts";

export interface ErrorSpec {
  readonly name: string;
  readonly type?: Type<unknown>;
}

export interface OperationSpec {
  /** Path parameters; every `{name}` in the path needs one. */
  readonly path?: Fields;
  readonly query?: Fields;
  readonly headers?: Fields;
  readonly body?: Type<unknown>;
  readonly returns?: Type<unknown>;
  /** HTTP status → error name, or name and body type. */
  readonly errors?: Readonly<Record<number, string | ErrorSpec>>;
  /** Middleware for this operation only, applied after the SDK-wide `use`. */
  readonly use?: readonly MiddlewareDef[];
  readonly stability?: Stability;
  readonly doc?: string;
  readonly deprecated?: string;
}

export interface OperationDef {
  readonly kind: "operation";
  readonly method: HttpMethod;
  readonly path: string;
  readonly spec: OperationSpec;
}

function operation(method: HttpMethod): (path: string, spec?: OperationSpec) => OperationDef {
  return (path, spec = {}) => ({ kind: "operation", method, path, spec });
}

export const get = operation("GET");
export const post = operation("POST");
export const put = operation("PUT");
export const patch = operation("PATCH");
export const del = operation("DELETE");
