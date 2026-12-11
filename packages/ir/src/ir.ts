// The sdkloom intermediate representation, version 0.
// It is the single source of truth between the TypeScript definition and every generator.
//
// Semantics generators must honour:
// - Forward compatibility: an enum value, object field, union tag or oneOf value the IR does not know is preserved,
//   never an error.
// - Types may refer to themselves, directly or through other types (a tree node); see recursiveField.
// - `optional` (the field may be absent) and `nullable` (the field may be null) are independent.
// - `stream` appears only as an operation body or result.

/**
 * `multipart` is a multipart/form-data body (RFC 7578) of text fields and files, only allowed as an operation body.
 * `datetime` (RFC 3339 date-time), `date` (RFC 3339 full-date) and `uuid` (RFC 9562) travel as JSON strings that SDKs
 * check when they decode them. `bytes` is a raw body or result, and base64 (RFC 4648 section 4) inside JSON. `unknown`
 * is any JSON value, kept as it was received.
 */
export type PrimitiveName =
  | "string"
  | "int"
  | "int64"
  | "number"
  | "bool"
  | "decimal"
  | "datetime"
  | "date"
  | "uuid"
  | "bytes"
  | "stream"
  | "multipart"
  | "secret"
  | "unknown";

export interface PrimitiveType {
  readonly kind: "primitive";
  readonly name: PrimitiveName;
}

export interface EnumType {
  readonly kind: "enum";
  readonly values: readonly string[];
}

export interface ListType {
  readonly kind: "list";
  readonly item: TypeNode;
}

export interface MapType {
  readonly kind: "map";
  readonly value: TypeNode;
}

export interface Field {
  /** The name in code, in every language's own casing. */
  readonly name: string;
  /** The JSON name when it differs from `name` (`replyTo` in code, "reply_to" on the wire); see wireName(). */
  readonly wire?: string;
  readonly type: TypeNode;
  readonly optional: boolean;
  readonly nullable: boolean;
  readonly doc?: string;
  readonly deprecated?: string;
  /**
   * Only on a secret field of a middleware's config (t.credential): the SDK user may give the value as text or as a
   * function that returns it (synchronously or not). SDKs call the function before every request the middleware handles
   * and hand the middleware the text, so a middleware never sees the difference.
   */
  readonly credential?: true;
}

export interface ObjectType {
  readonly kind: "object";
  readonly fields: readonly Field[];
}

export interface UnionVariant {
  /** Value of the discriminator field that selects this variant. */
  readonly tag: string;
  /** Name of an object type. */
  readonly type: string;
}

export interface UnionType {
  readonly kind: "union";
  readonly discriminator: string;
  readonly variants: readonly UnionVariant[];
}

/**
 * A value that is one of several types told apart by their JSON kind, such as a string or a list of strings. Like
 * object and union it is a named type, used through a ref, as the type of a model field (or of the items of a list or
 * map field), or as an operation body or result. The variants are at least two and have different JSON kinds (see
 * variantKind), except that several may be objects (models and unions, no map): an object is the first of them whose
 * required fields it has (see objectVariants). A value no variant matches (another JSON kind, or an object without the
 * required fields of any object variant) decodes to an unknown variant that keeps the JSON as received and is sent back
 * unchanged. JSON null is not a value of a oneOf: a nullable field says so.
 */
export interface OneOfType {
  readonly kind: "oneOf";
  readonly variants: readonly TypeNode[];
}

export interface RefType {
  readonly kind: "ref";
  readonly name: string;
}

export type TypeNode = PrimitiveType | EnumType | ListType | MapType | ObjectType | UnionType | OneOfType | RefType;

export interface NamedType {
  readonly name: string;
  readonly type: TypeNode;
  readonly doc?: string;
  readonly deprecated?: string;
}

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS";
export type ParamLocation = "path" | "query" | "header";
export type Stability = "stable" | "beta" | "experimental";

export interface Param {
  /** The name in code, in every language's own casing (`perPage`). */
  readonly name: string;
  /** The name sent over HTTP when it differs from `name` (`per_page`, `X-Request-Id`, `{receipt_id}`); see paramWireName(). */
  readonly wire?: string;
  readonly in: ParamLocation;
  readonly type: TypeNode;
  readonly optional: boolean;
  readonly doc?: string;
}

/**
 * A response header an operation promises: generated SDKs read it from the response and hand it over, typed, next to the
 * result (`ETag`, `X-RateLimit-Remaining`, `Location`). `type` is a string, int, int64, number, bool, decimal or datetime
 * primitive, or an enum; an optional header may be absent.
 */
export interface ResponseHeader {
  /** The name in code, in every language's own casing (`rateLimitRemaining`). */
  readonly name: string;
  /** The header name when it differs from `name` (`X-RateLimit-Remaining`); matched case-insensitively. */
  readonly wire?: string;
  readonly type: TypeNode;
  readonly optional: boolean;
  readonly doc?: string;
}

/**
 * One part of a typed multipart/form-data body: a text field or a file. SDKs check a form against these before sending
 * it: a required part must be there, a text field must not be a file and a file must have one. `contentType` is the
 * media type a file part is sent with when the caller gives none.
 */
export interface MultipartPart {
  readonly name: string;
  readonly file: boolean;
  readonly optional: boolean;
  readonly contentType?: string;
  readonly doc?: string;
}

export interface ErrorResponse {
  readonly status: number;
  readonly name: string;
  readonly type?: TypeNode;
}

/**
 * How an operation's pages chain. cursor: each page names the next in its `next` field, sent back as query parameter
 * `param`, or, when `in` is "body", as the field of the request body that the dotted path `param` names (field names,
 * outermost first, e.g. "variables.after" for a GraphQL cursor); the last page has no cursor (absent, null or "").
 * offset: query parameter `param` advances by the number of
 * items; an empty page, or one shorter than query parameter `limit` when that is set, is the last. after: the page's
 * bool field `more` says another page follows, which is fetched with query parameter `param` set to field `id` of the
 * page's last item (Stripe style `has_more` and `starting_after`).
 */
export type Pagination =
  | { readonly kind: "cursor"; readonly items: string; readonly next: string; readonly param: string; readonly in?: "body" }
  | { readonly kind: "offset"; readonly items: string; readonly param: string; readonly limit?: string }
  | { readonly kind: "after"; readonly items: string; readonly more: string; readonly param: string; readonly id: string }
  /** The response's Link header names the next page (rel="next"); items is the list field, or absent when the result is the list. */
  | { readonly kind: "link"; readonly items?: string };

export interface Operation {
  readonly name: string;
  readonly method: HttpMethod;
  readonly path: string;
  readonly params: readonly Param[];
  readonly body?: TypeNode;
  /**
   * The body (a model of flat fields: scalars, enums and lists of them) is sent as application/x-www-form-urlencoded: a
   * list repeats its name, an absent or null field is left out.
   */
  readonly form?: true;
  /** The Content-Type the body is sent with instead of the default of its kind (application/merge-patch+json, image/png); not for form or multipart bodies. */
  readonly contentType?: string;
  /** The typed parts of a multipart body; without it any text fields and files are accepted. */
  readonly multipart?: readonly MultipartPart[];
  readonly returns?: TypeNode;
  /**
   * The response body may be JSON `null` (t.nullable on `returns`): `returns` is the base type and the result is that type
   * or null. Not allowed with events, pagination, wait, or a stream, bytes or multipart result.
   */
  readonly returnsNullable?: boolean;
  /** The result may be absent: a 204 No Content or an empty body gives no result instead of an error. */
  readonly returnsOptional?: boolean;
  /**
   * The media type sent in Accept and expected back (text/csv, application/xml, application/vnd.api+json). Unless it
   * is a JSON type (see isJsonMediaType) the response is read as text and `returns` is a string (see textResult), or
   * as bytes or a stream.
   */
  readonly accept?: string;
  /** Response headers handed over, typed, with the result. */
  readonly responseHeaders?: readonly ResponseHeader[];
  readonly errors: readonly ErrorResponse[];
  readonly stability: Stability;
  /** Middleware names applied to this operation, in order. */
  readonly use: readonly string[];
  /**
   * Names of SDK-wide middleware (of Ir.use) this operation does not run: a public endpoint leaves out the
   * authentication middleware (OpenAPI `security: []`), and an operation that accepts only some schemes leaves out the
   * others. Empty or absent: every SDK-wide middleware runs.
   */
  readonly skip?: readonly string[];
  /**
   * The authentication this operation accepts, as in OpenAPI `security`: a list of alternatives, any one of which is
   * enough (OR), each the names of middleware that authenticate together (AND). `[]` is a public endpoint. It documents
   * the operation and is checked against `use` and `skip`: every middleware it names runs for the operation, and an
   * authentication middleware that it does not name is in `skip`. Middleware of alternatives that are not configured
   * pass the request on unchanged (the recipes do), so the configured alternative authenticates the call.
   */
  readonly auth?: readonly (readonly string[])[];
  /** The operation returns one page of a list; generated SDKs also offer an iterator over every item. */
  readonly paginate?: Pagination;
  /**
   * The response is a stream of server-sent events (text/event-stream) whose `data` has this type; generated SDKs return
   * an iterator over the events. A string type keeps the data as text, any other type reads it as JSON.
   */
  readonly events?: TypeNode;
  /** A long-running operation: SDKs also offer <name>AndWait, which polls another operation until the work is done. */
  readonly wait?: Wait;
  /** The first API version (of Ir.apiVersions) that has this operation; a client pinned to an older one refuses it. */
  readonly since?: string;
  readonly doc?: string;
  readonly deprecated?: string;
}

/**
 * How to wait for a long-running operation: call `poll` with path parameter `param` set to field `from` of the result
 * (a string or an int, like the parameter), every `intervalMs`, until field `field` of the result is one of `done`; give
 * up after `timeoutMs`. Every other parameter of `poll` that the operation has too (same name, location and type) is
 * passed on from the operation's own arguments (see retainedPollParams). The operation and `poll` return the same model.
 */
export interface Wait {
  readonly poll: string;
  readonly param: string;
  readonly from: string;
  readonly field: string;
  readonly done: readonly string[];
  readonly intervalMs: number;
  readonly timeoutMs: number;
}

export interface Server {
  readonly name: string;
  readonly url: string;
}

/** A middleware the SDK uses. Its code is not part of the IR; `config` becomes client options. */
export interface Middleware {
  readonly name: string;
  readonly config: readonly Field[];
  readonly doc?: string;
  /** The middleware authenticates requests; an operation's `auth` that does not name it skips it. */
  readonly auth?: true;
}

/** The HMAC hash functions a webhook may be signed with. */
export type HmacAlgorithm = "sha1" | "sha256" | "sha512";

/**
 * A composite signature header: `key=value` parameters joined by `separator`, as Stripe sends `t=1492774577,v1=5257...,v0=6ffb...`.
 * The values of the parameters named `signatureKey` are the signatures (several may be present, other names are ignored);
 * `signed` may use any parameter as `{@name}` and `timestamp.key` names the timestamp parameter.
 */
export interface CompositeSignature {
  readonly separator: string;
  readonly signatureKey: string;
}

/**
 * How a webhook's sender signs it, with HMAC (SHA-256 unless `algorithm` says otherwise). `signed` is the signed text:
 * `{body}` is the raw body, `{name}` the value of header `name` and `{@name}` the value of the parameter `name` of a
 * composite header. The signature header may hold several signatures separated by `separator`, each starting with
 * `prefix`, or be a `composite` header (then there is no `separator` or `prefix`). With `timestamp`, the header's (or
 * the composite parameter's) value (seconds since 1970) must be within `toleranceSeconds` of now. The secret is text, or
 * base64 after `secretPrefix` is removed. Verifiers take one secret or a list of them (secret rotation).
 */
export interface HmacSignature {
  readonly kind: "hmac";
  readonly algorithm: HmacAlgorithm;
  readonly header: string;
  readonly encoding: "hex" | "base64";
  readonly prefix?: string;
  readonly separator?: string;
  readonly composite?: CompositeSignature;
  readonly signed: string;
  /** The timestamp is in header `header`, or in the parameter `key` of a composite signature header. */
  readonly timestamp?: { readonly header?: string; readonly key?: string; readonly toleranceSeconds: number };
  readonly secret: "text" | "base64";
  readonly secretPrefix?: string;
}

/** A request the API sends to its users: SDKs verify its signature and read its body as `payload`. */
export interface Webhook {
  readonly name: string;
  readonly payload: TypeNode;
  readonly signature: HmacSignature;
  readonly doc?: string;
}

/**
 * A pure function the SDK exports (fees, formatting, checks): written once in the definition, transpiled to every
 * language. Inputs and result are int, number, string or bool.
 */
export interface LogicFunction {
  readonly name: string;
  readonly input: readonly Field[];
  readonly returns: TypeNode;
  readonly doc?: string;
}

export interface Ir {
  readonly irVersion: 0;
  readonly name: string;
  readonly doc?: string;
  readonly servers: readonly Server[];
  readonly defaultServer: string;
  /** Middleware names applied to every operation, in order. */
  readonly use: readonly string[];
  readonly middlewares: readonly Middleware[];
  readonly types: readonly NamedType[];
  readonly operations: readonly Operation[];
  readonly webhooks?: readonly Webhook[];
  /** Pure functions the SDK exports, transpiled from the definition. */
  readonly logic?: readonly LogicFunction[];
  /** The API versions a client can pin, oldest first, sent in `header` on every request; the newest is the default. */
  readonly apiVersions?: ApiVersions;
}

export interface ApiVersions {
  readonly header: string;
  readonly values: readonly string[];
}
