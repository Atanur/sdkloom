// Type builders SDK authors use to describe data: t.*, model() and union().
// Every builder returns a plain value; the extractor turns these values into the IR.

import type { PrimitiveName } from "@sdkloom/ir";

declare const PHANTOM: unique symbol;

export interface Meta {
  readonly doc?: string;
  readonly deprecated?: string;
}

/** Options of a type used as a model field or a parameter: `wire` is its JSON, path, query or header name when it differs from its name in code. */
export interface FieldMeta extends Meta {
  readonly wire?: string;
}

export interface PrimitiveDef extends FieldMeta {
  readonly kind: "primitive";
  readonly name: PrimitiveName;
  /** The typed parts of a `multipart` body (see t.multipart and part). */
  readonly parts?: Readonly<Record<string, MultipartPartDef>>;
  /** A middleware config secret the SDK user may also give as a function (see t.credential). */
  readonly credential?: true;
}

/** One part of a typed multipart body, made with part.field() or part.file(). */
export interface MultipartPartDef extends Meta {
  readonly kind: "field" | "file";
  readonly optional?: boolean;
  /** The media type a file is sent with when the caller gives none. */
  readonly contentType?: string;
}

export interface PartOptions extends Meta {
  /** The part may be left out of the form. */
  readonly optional?: boolean;
}

export interface FilePartOptions extends PartOptions {
  readonly contentType?: string;
}

/** The parts of a typed multipart body, for `t.multipart({ note: part.field(), upload: part.file({ contentType: "text/csv" }) })`. */
export const part = {
  /** A text field. */
  field: (options: PartOptions = {}): MultipartPartDef => ({ kind: "field", ...options }),
  /** A file: it has a file name and a content type. */
  file: (options: FilePartOptions = {}): MultipartPartDef => ({ kind: "file", ...options }),
};
export interface EnumDef extends FieldMeta {
  readonly kind: "enum";
  readonly values: readonly string[];
}
export interface ListDef extends FieldMeta {
  readonly kind: "list";
  readonly item: Def;
}
export interface MapDef extends FieldMeta {
  readonly kind: "map";
  readonly value: Def;
}
export interface ModelDef extends Meta {
  readonly kind: "model";
  readonly name: string;
  readonly fields: Readonly<Record<string, Def>>;
}
export interface UnionDef extends Meta {
  readonly kind: "union";
  readonly name: string;
  readonly discriminator: string;
  readonly variants: Readonly<Record<string, ModelDef>>;
}
/** A value of one of several types told apart by their JSON kind; `name` is derived from the variants when absent. */
export interface OneOfDef extends Meta {
  readonly kind: "oneOf";
  readonly name?: string;
  readonly variants: readonly Def[];
}
export interface OptionalDef {
  readonly kind: "optional";
  readonly inner: Def;
}
export interface NullableDef {
  readonly kind: "nullable";
  readonly inner: Def;
}

/** A model field sent under another JSON name; unwrapped like optional and nullable, only allowed on model fields. */
export interface WireDef {
  readonly kind: "wire";
  readonly wire: string;
  readonly inner: Def;
}

/** A type read only when the definition is extracted, so a model can refer to itself or to a model declared after it. */
export interface LazyDef {
  readonly kind: "lazy";
  readonly get: () => Def;
}

export type Def = PrimitiveDef | EnumDef | ListDef | MapDef | ModelDef | UnionDef | OneOfDef | OptionalDef | NullableDef | WireDef | LazyDef;

/** A described type. `T` is the TypeScript type it stands for (used only for inference). */
export interface Type<T> {
  readonly def: Def;
  readonly [PHANTOM]?: T;
}

export interface ModelType<T> extends Type<T> {
  readonly def: ModelDef;
}

export type Infer<X> = X extends Type<infer T> ? T : never;
export type Fields = Readonly<Record<string, Type<unknown>>>;
export type InferFields<F extends Fields> = { readonly [K in keyof F]: Infer<F[K]> };

/** A multipart/form-data body as the definition sees it: text fields and files, in order. */
export interface MultipartForm {
  readonly parts: readonly { readonly name: string; readonly value: string | Uint8Array; readonly filename?: string; readonly contentType?: string }[];
}

/** A byte stream used as an operation body or result. */
export type ByteStream = AsyncIterable<Uint8Array>;

export function metaOf(options: Meta | undefined): Meta {
  return {
    ...(options?.doc === undefined ? {} : { doc: options.doc }),
    ...(options?.deprecated === undefined ? {} : { deprecated: options.deprecated }),
  };
}

export function fieldMetaOf(options: FieldMeta | undefined): FieldMeta {
  return { ...metaOf(options), ...(options?.wire === undefined ? {} : { wire: options.wire }) };
}

function primitive<T>(name: PrimitiveName): (options?: FieldMeta) => Type<T> {
  return (options) => ({ def: { kind: "primitive", name, ...fieldMetaOf(options) } });
}

/** Options of t.oneOf: `name` names the generated type (StringOrStringList when absent). */
export interface OneOfOptions extends Meta {
  readonly name?: string;
}

function oneOf(...args: readonly (Type<unknown> | OneOfOptions)[]): Type<never> {
  const last = args.at(-1);
  const options = last !== undefined && !("def" in last) ? last : undefined;
  const variants = (options === undefined ? args : args.slice(0, -1)) as readonly Type<unknown>[];
  return { def: { kind: "oneOf", ...(options?.name === undefined ? {} : { name: options.name }), variants: variants.map((variant) => variant.def), ...metaOf(options) } };
}

export const t = {
  string: primitive<string>("string"),
  /** A whole number that stays exact in JavaScript up to 2^53 (Number.MAX_SAFE_INTEGER); use `int64` for ids and counters that can exceed that. */
  int: primitive<number>("int"),
  /**
   * A signed 64-bit integer (-2^63 to 2^63-1) that is never rounded: `bigint` in TypeScript, `int64` in Go, `long` in
   * Java and C#, `i64` in Rust and `int` in Python. It travels as a JSON number; the TypeScript SDK reads its digits
   * from the response text instead of going through a double.
   */
  int64: primitive<bigint>("int64"),
  number: primitive<number>("number"),
  bool: primitive<boolean>("bool"),
  /** Exact decimal, carried as a string ("10.50") so no precision is lost. */
  decimal: primitive<string>("decimal"),
  /** An RFC 3339 date-time ("2026-01-01T00:00:00Z"), kept as the string received; SDKs refuse one that is not. */
  datetime: primitive<string>("datetime"),
  /** An RFC 3339 full-date ("2026-01-01"), kept as the string received; SDKs refuse one that is not. */
  date: primitive<string>("date"),
  /** A UUID (RFC 9562) in its 8-4-4-4-12 hex form, kept as the string received; SDKs refuse one that is not. */
  uuid: primitive<string>("uuid"),
  /** Raw bytes as an operation body or result; inside JSON (a model field, a list) they travel as base64 (RFC 4648). */
  bytes: primitive<Uint8Array>("bytes"),
  /** Any JSON value (an object, a list, a string, a number, a bool or null), kept as received. */
  unknown: primitive<unknown>("unknown"),
  stream: primitive<ByteStream>("stream"),
  /**
   * A multipart/form-data body of text fields and files (RFC 7578); only an operation body. Without arguments any
   * fields and files are accepted; name the parts (see `part`) and SDKs check a form against them before sending it.
   */
  multipart: (parts?: Readonly<Record<string, MultipartPartDef>>): Type<MultipartForm> => ({
    def: { kind: "primitive", name: "multipart", ...(parts === undefined ? {} : { parts }) },
  }),
  /** A string that is never logged or emitted in plain text. */
  secret: primitive<string>("secret"),
  /**
   * A middleware config secret the SDK user gives either as text or as a function that returns it, possibly
   * asynchronously (a token provider backed by Vault, AWS STS, or a GCP or Azure workload identity). Every SDK calls the
   * function before each request the middleware handles, so the middleware always reads the current text in
   * `ctx.config`. Only for middleware config; it is a secret otherwise.
   */
  credential: (options?: FieldMeta): Type<string> => ({ def: { kind: "primitive", name: "secret", credential: true, ...fieldMetaOf(options) } }),
  enum<const V extends readonly string[]>(values: V, options?: FieldMeta): Type<V[number]> {
    return { def: { kind: "enum", values: [...values], ...fieldMetaOf(options) } };
  },
  list<T>(item: Type<T>, options?: FieldMeta): Type<readonly T[]> {
    return { def: { kind: "list", item: item.def, ...fieldMetaOf(options) } };
  },
  map<T>(value: Type<T>, options?: FieldMeta): Type<Readonly<Record<string, T>>> {
    return { def: { kind: "map", value: value.def, ...fieldMetaOf(options) } };
  },
  /**
   * A value that is one of several types told apart by their JSON kind: a string, a number, a bool, a list or an
   * object (a model, map or union). `t.oneOf(t.string(), t.list(t.string()))` is a string or a list of strings; every
   * SDK gets a type for it, named after its variants (StringOrStringList) unless the last argument gives a `name`.
   * Only as the type of a model field, or of the items of a list or map field.
   */
  oneOf: oneOf as {
    <A, B>(a: Type<A>, b: Type<B>, options?: OneOfOptions): Type<A | B>;
    <A, B, C>(a: Type<A>, b: Type<B>, c: Type<C>, options?: OneOfOptions): Type<A | B | C>;
    <A, B, C, D>(a: Type<A>, b: Type<B>, c: Type<C>, d: Type<D>, options?: OneOfOptions): Type<A | B | C | D>;
    <A, B, C, D, E>(a: Type<A>, b: Type<B>, c: Type<C>, d: Type<D>, e: Type<E>, options?: OneOfOptions): Type<A | B | C | D | E>;
  },
  /**
   * The model field or parameter is sent as `name` while keeping its own name in code (`replyTo` ↔ "reply_to", or a
   * `perPage` query parameter sent as "per_page"). For a string, number, enum, list or map, `{ wire }` in its options
   * does the same; this wraps any type, models and unions too.
   */
  wire<T>(name: string, inner: Type<T>): Type<T> {
    return { def: { kind: "wire", wire: name, inner: inner.def } };
  },
  /**
   * A type read later, so a model can refer to itself or to one declared after it:
   * `const Node: ModelType<NodeShape> = model("Node", { children: t.list(t.lazy(() => Node)) })`. TypeScript cannot
   * infer a type that refers to itself, so the constant names its type (an interface written for it).
   */
  lazy<T>(get: () => Type<T>): Type<T> {
    return { def: { kind: "lazy", get: () => get().def } };
  },
  /** The field or parameter may be absent. */
  optional<T>(inner: Type<T>): Type<T | undefined> {
    return { def: { kind: "optional", inner: inner.def } };
  },
  /** The field may be present with the value null. */
  nullable<T>(inner: Type<T>): Type<T | null> {
    return { def: { kind: "nullable", inner: inner.def } };
  },
};

/** A named object type. Generators emit one class or interface per model. */
export function model<F extends Fields>(name: string, fields: F, options?: Meta): ModelType<InferFields<F>> {
  const defs = Object.fromEntries(Object.entries(fields).map(([key, type]) => [key, type.def]));
  return { def: { kind: "model", name, fields: defs, ...metaOf(options) } };
}

/** A named union whose variant is selected by the value of the `discriminator` field. */
export function union<V extends Readonly<Record<string, ModelType<unknown>>>>(
  name: string,
  discriminator: string,
  variants: V,
  options?: Meta,
): Type<Infer<V[keyof V]>> {
  const defs = Object.fromEntries(Object.entries(variants).map(([tag, type]) => [tag, type.def]));
  return { def: { kind: "union", name, discriminator, variants: defs, ...metaOf(options) } };
}
