// HTTP operations: get(), post(), put(), patch(), del().

import type { HttpMethod, Pagination, Stability } from "@sdkloom/ir";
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
  /** The operation returns one page; SDKs also get an iterator over every item (see page.cursor, page.offset). */
  readonly paginate?: Pagination;
  /** The response is a stream of server-sent events whose data has this type; SDKs return an iterator over them. */
  readonly events?: Type<unknown>;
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

/** How pages chain, for `paginate`. */
export const page = {
  /** Each page names the next one: `next` is a field of the page, sent back as query parameter `param`. */
  cursor: (spec: { readonly items: string; readonly next: string; readonly param: string }): Pagination => ({ kind: "cursor", ...spec }),
  /** Query parameter `param` advances by the number of items; `limit` (a query parameter) ends on a short page. */
  offset: (spec: { readonly items: string; readonly param: string; readonly limit?: string }): Pagination => ({ kind: "offset", ...spec }),
  /** The response's Link header names the next page (rel="next"); `items` is the page's list field, or leave it out when the operation returns the list. */
  link: (spec: { readonly items?: string } = {}): Pagination => ({ kind: "link", ...spec }),
};

export const get = operation("GET");
export const post = operation("POST");
export const put = operation("PUT");
export const patch = operation("PATCH");
export const del = operation("DELETE");
