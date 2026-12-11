// HTTP operations: get(), post(), put(), patch(), del(), head(), options().

import type { HttpMethod, Pagination, Stability, Wait } from "@sdkloom/ir";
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
  /**
   * A model of flat fields (scalars, enums and lists of them) sent as application/x-www-form-urlencoded, in place of
   * `body`: an OAuth2 token request, say. SDKs take it as the `body` argument.
   */
  readonly form?: Type<unknown>;
  /** The Content-Type `body` is sent with instead of its default: "application/merge-patch+json", "application/vnd.api+json", "image/png" for bytes. */
  readonly contentType?: string;
  /**
   * What the operation returns. `t.optional(...)` makes the result optional: a 204 No Content or an empty body gives
   * no result (undefined, None, null, nil, Option::None, an empty Optional) instead of an error.
   */
  readonly returns?: Type<unknown>;
  /**
   * The media type sent in Accept and expected back. A JSON one ("application/vnd.api+json") only changes the header; any other one
   * ("text/csv", "text/plain", "application/xml") makes the response text, so `returns` is `t.string()`; for
   * `t.bytes()` and `t.stream()` it replaces the any-type Accept they send by default.
   */
  readonly accept?: string;
  /** Response headers SDKs hand over, typed, with the result (`etag`, `rateLimitRemaining`); wire names as in the other parameters. */
  readonly responseHeaders?: Fields;
  /** HTTP status → error name, or name and body type. */
  readonly errors?: Readonly<Record<number, string | ErrorSpec>>;
  /** Middleware for this operation only, applied after the SDK-wide `use`. */
  readonly use?: readonly MiddlewareDef[];
  /** SDK-wide middleware this operation does not run (a public endpoint leaves out the authentication middleware). */
  readonly skip?: readonly MiddlewareDef[];
  /**
   * The authentication this operation accepts, as in OpenAPI `security`: alternatives, any one of which is enough (OR),
   * each the middleware that authenticate together (AND). `auth: []` is a public endpoint. SDK-wide middleware declared
   * with `auth: true` that no alternative names is skipped, and a named middleware that is not SDK-wide runs for this
   * operation, after the SDK-wide ones.
   */
  readonly auth?: readonly (readonly MiddlewareDef[])[];
  /** The operation returns one page; SDKs also get an iterator over every item (see page.cursor, page.after, page.offset, page.link). */
  readonly paginate?: Pagination;
  /** The response is a stream of server-sent events whose data has this type; SDKs return an iterator over them. */
  readonly events?: Type<unknown>;
  /** A long-running operation: SDKs also get <name>AndWait, polling another operation until the work is done (see poll()). */
  readonly wait?: Wait;
  /** The first API version (of the SDK's apiVersions) that has this operation. */
  readonly since?: string;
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
  /**
   * Each page names the next one: `next` is a field of the page, sent back as query parameter `param`, or, with `body`,
   * as the optional string field of the request body that the dotted path names (`body: "variables.after"` for a GraphQL
   * query: every field before the last must be a required model).
   */
  cursor: (spec: { readonly items: string; readonly next: string } & ({ readonly param: string; readonly body?: undefined } | { readonly body: string; readonly param?: undefined })): Pagination =>
    spec.body === undefined ? { kind: "cursor", items: spec.items, next: spec.next, param: spec.param } : { kind: "cursor", items: spec.items, next: spec.next, param: spec.body, in: "body" },
  /** A bool field `more` of the page says another page follows; it is fetched with query parameter `param` set to field `id` (default "id") of the last item. */
  after: (spec: { readonly items: string; readonly more: string; readonly param: string; readonly id?: string }): Pagination => ({ kind: "after", ...spec, id: spec.id ?? "id" }),
  /** Query parameter `param` advances by the number of items; `limit` (a query parameter) ends on a short page. */
  offset: (spec: { readonly items: string; readonly param: string; readonly limit?: string }): Pagination => ({ kind: "offset", ...spec }),
  /** The response's Link header names the next page (rel="next"); `items` is the page's list field, or leave it out when the operation returns the list. */
  link: (spec: { readonly items?: string } = {}): Pagination => ({ kind: "link", ...spec }),
};

/**
 * Waits for a long-running operation: calls operation `poll` with path parameter `param` set to field `from` of the
 * result (a string or an int, matching the parameter), every `intervalMs` (default 1000), until field `field` is one of
 * `done`; fails after `timeoutMs` (default 600000). Other parameters of `poll` (a repository's owner and name, say) are
 * taken from the operation's own arguments when it has parameters of the same name and type.
 */
export function poll(spec: { readonly poll: string; readonly param: string; readonly from: string; readonly field: string; readonly done: readonly string[]; readonly intervalMs?: number; readonly timeoutMs?: number }): Wait {
  return { ...spec, intervalMs: spec.intervalMs ?? 1000, timeoutMs: spec.timeoutMs ?? 600_000 };
}

export const get = operation("GET");
export const post = operation("POST");
export const put = operation("PUT");
export const patch = operation("PATCH");
export const del = operation("DELETE");
export const head = operation("HEAD");
export const options = operation("OPTIONS");
