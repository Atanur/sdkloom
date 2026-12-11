// Turns an sdk() definition into the IR and collects middleware source code.

import {
  oneOfName,
  validateIr,
  type ErrorResponse,
  type Field,
  type Ir,
  type Middleware,
  type NamedType,
  type MultipartPart,
  type Operation,
  type Param,
  type ResponseHeader,
  type ParamLocation,
  type TypeNode,
} from "@sdkloom/ir";
import type { MiddlewareDef } from "./middleware.ts";
import type { ErrorSpec, OperationDef, OperationSpec } from "./operations.ts";
import type { SdkDef } from "./sdk.ts";
import { metaOf, type Def, type Fields, type Meta, type ModelDef, type MultipartPartDef, type OneOfDef, type UnionDef } from "./types.ts";

/**
 * The server a logic-only package (no operations or webhooks) gets when its definition names none. The .invalid
 * top-level domain is reserved (RFC 2606, section 2) and never resolves, so a client of such a package cannot reach
 * anything by accident.
 */
export const LOGIC_ONLY_SERVER = { name: "none", url: "https://logic-only.invalid" } as const;

export class ExtractError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(`invalid SDK definition:\n  ${issues.join("\n  ")}`);
    this.name = "ExtractError";
    this.issues = issues;
  }
}

export interface Extraction {
  readonly ir: Ir;
  /** Middleware name → its function source, for generators that emit TypeScript. */
  readonly middlewareSources: ReadonlyMap<string, string>;
  /** Logic function name → its function source. */
  readonly logicSources: ReadonlyMap<string, string>;
}

interface Unwrapped {
  readonly def: Def;
  readonly optional: boolean;
  readonly nullable: boolean;
  /** The JSON name set with t.wire() or a `wire` option, when it is not the field's own name. */
  readonly wire?: string;
}

/** The type a t.lazy() stands for; a lazy that stands for another lazy is followed too. */
function resolve(def: Def): Def {
  let current = def;
  for (let depth = 0; current.kind === "lazy"; depth += 1) {
    if (depth > MAX_LAZY_DEPTH) fail("t.lazy() refers only to itself");
    current = current.get();
  }
  return current;
}

const MAX_LAZY_DEPTH = 64;

function unwrap(def: Def): Unwrapped {
  let current = resolve(def);
  let optional = false;
  let nullable = false;
  let wire: string | undefined;
  while (current.kind === "optional" || current.kind === "nullable" || current.kind === "wire") {
    if (current.kind === "optional") optional = true;
    else if (current.kind === "nullable") nullable = true;
    else if (wire !== undefined && wire !== current.wire) fail(`a field cannot have two wire names (${wire} and ${current.wire})`);
    else wire = current.wire;
    current = resolve(current.inner);
  }
  const own = current.kind === "primitive" || current.kind === "enum" || current.kind === "list" || current.kind === "map" ? current.wire : undefined;
  if (wire !== undefined && own !== undefined && wire !== own) fail(`a field cannot have two wire names (${own} and ${wire})`);
  wire = wire ?? own;
  return { def: current, optional, nullable, ...(wire === undefined ? {} : { wire }) };
}

/** Docs on primitive, enum, list and map types describe the field; named types keep their own. */
function fieldMeta(def: Def): Meta {
  return def.kind === "primitive" || def.kind === "enum" || def.kind === "list" || def.kind === "map" ? metaOf(def) : {};
}

function byName<T extends { readonly name: string }>(a: T, b: T): number {
  if (a.name === b.name) return 0;
  return a.name < b.name ? -1 : 1;
}

/** JSON with sorted keys, to compare two type nodes. */
function stable(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    typeof item === "object" && item !== null && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : item,
  );
}

function fail(message: string): never {
  throw new ExtractError([message]);
}

const PARAM_SOURCES: readonly (readonly [ParamLocation, "path" | "query" | "headers"])[] = [
  ["path", "path"],
  ["query", "query"],
  ["header", "headers"],
];

export function extract(definition: SdkDef): Extraction {
  const named = new Map<string, ModelDef | UnionDef>();
  const types = new Map<string, NamedType>();
  const middlewares = new Map<string, MiddlewareDef>();

  const toNode = (given: Def, path: string): TypeNode => {
    const def = resolve(given);
    switch (def.kind) {
      case "primitive":
        return { kind: "primitive", name: def.name };
      case "enum":
        return { kind: "enum", values: [...def.values] };
      case "list":
        return { kind: "list", item: toNode(def.item, `${path}[]`) };
      case "map":
        return { kind: "map", value: toNode(def.value, `${path}{}`) };
      case "model":
      case "union":
        return register(def);
      case "oneOf":
        return registerOneOf(def, path);
      case "optional":
      case "nullable":
        return fail(`${path}: optional and nullable are only allowed on fields and parameters`);
      case "wire":
        return fail(`${path}: a wire name is only allowed on model fields`);
      case "lazy":
        return fail(`${path}: t.lazy() did not give a type`);
    }
  };

  /** A model field keeps its JSON name in `wire` when that is not its name; other fields cannot be renamed. */
  const toField = (name: string, def: Def, path: string, renamable = false): Field => {
    const inner = unwrap(def);
    if (inner.wire !== undefined && !renamable) fail(`${path}: a wire name is only allowed on model fields`);
    const wire = inner.wire === undefined || inner.wire === name ? {} : { wire: inner.wire };
    return { name, type: toNode(inner.def, path), optional: inner.optional, nullable: inner.nullable, ...wire, ...fieldMeta(inner.def) };
  };

  /** A oneOf is a named type; the same variants (and doc) under the same name are one type. */
  const registerOneOf = (def: OneOfDef, path: string): TypeNode => {
    const variants = def.variants.map((variant, index) => {
      if (resolve(variant) !== unwrap(variant).def) fail(`${path}: a oneOf variant cannot be optional, nullable or have a wire name`);
      return toNode(variant, `${path}|${index}`);
    });
    const name = def.name ?? oneOfName(variants);
    const type: NamedType = { name, type: { kind: "oneOf", variants }, ...metaOf(def) };
    const existing = types.get(name);
    if (existing !== undefined && stable(existing) !== stable(type)) fail(`two different types are named ${name}`);
    types.set(name, type);
    return { kind: "ref", name };
  };

  const register = (def: ModelDef | UnionDef): TypeNode => {
    const existing = named.get(def.name);
    if (existing !== undefined && existing !== def) fail(`two different types are named ${def.name}`);
    if (existing === undefined && types.has(def.name)) fail(`two different types are named ${def.name}`);
    if (existing === undefined) {
      named.set(def.name, def);
      const type: TypeNode =
        def.kind === "model"
          ? { kind: "object", fields: Object.entries(def.fields).map(([key, field]) => toField(key, field, `types.${def.name}.${key}`, true)) }
          : {
              kind: "union",
              discriminator: def.discriminator,
              variants: Object.entries(def.variants).map(([tag, variant]) => {
                register(variant);
                return { tag, type: variant.name };
              }),
            };
      types.set(def.name, { name: def.name, type, ...metaOf(def) });
    }
    return { kind: "ref", name: def.name };
  };

  const useMiddleware = (list: readonly MiddlewareDef[] | undefined): string[] =>
    (list ?? []).map((entry) => {
      const existing = middlewares.get(entry.name);
      if (existing !== undefined && existing !== entry) fail(`two different middleware are named ${entry.name}`);
      middlewares.set(entry.name, entry);
      return entry.name;
    });

  /**
   * `use`, `skip` and `auth` of an operation. Its `auth` alternatives skip every SDK-wide authentication middleware they
   * do not name and add the ones they name that are not SDK-wide to `use`.
   */
  const operationAuth = (operation: string, spec: OperationSpec): { use: string[]; skip?: string[]; auth?: string[][] } => {
    const own = useMiddleware(spec.use);
    const skipped = useMiddleware(spec.skip);
    for (const name of skipped) if (!sdkWide().includes(name)) fail(`operation ${operation}: skip names ${name}, which is not SDK-wide middleware`);
    if (spec.auth === undefined) return { use: own, ...(skipped.length === 0 ? {} : { skip: skipped }) };
    const auth = spec.auth.map((alternative) => useMiddleware(alternative));
    const named = new Set(auth.flat());
    const authSkip = sdkWide().filter((name) => middlewares.get(name)?.auth === true && !named.has(name));
    const conflict = skipped.find((name) => named.has(name));
    if (conflict !== undefined) fail(`operation ${operation}: ${conflict} is both skipped and named in auth`);
    const skip = [...new Set([...skipped, ...authSkip])];
    const added = [...named].filter((name) => !sdkWide().includes(name) && !own.includes(name));
    return { use: [...own, ...added], ...(skip.length === 0 ? {} : { skip }), auth };
  };
  let sdkWideNames: string[] | undefined;
  const sdkWide = (): string[] => sdkWideNames ?? fail("SDK-wide middleware are read before they are known");

  const toParams = (operation: string, spec: OperationSpec): Param[] =>
    PARAM_SOURCES.flatMap(([location, key]) =>
      Object.entries(spec[key] ?? ({} as Fields)).map(([name, type]): Param => {
        const path = `operations.${operation}.${key}.${name}`;
        const inner = unwrap(type.def);
        if (inner.nullable) fail(`${path}: parameters cannot be nullable; use t.optional`);
        const doc = fieldMeta(inner.def).doc;
        // A parameter keeps the name it is sent under in `wire` when that is not its name in code.
        const wire = inner.wire === undefined || inner.wire === name ? {} : { wire: inner.wire };
        return { name, ...wire, in: location, type: toNode(inner.def, path), optional: inner.optional, ...(doc === undefined ? {} : { doc }) };
      }),
    );

  /** A result may be null (t.nullable) or absent (t.optional: a 204 No Content or an empty body), not both, and is never renamed. */
  const unwrapResult = (def: Def, path: string): Unwrapped => {
    const inner = unwrap(def);
    if (inner.optional && inner.nullable) fail(`${path}: a result is either optional (no content) or nullable (a null body), not both`);
    if (inner.wire !== undefined) fail(`${path}: a wire name is only allowed on model fields`);
    return inner;
  };

  const toResponseHeaders = (operation: string, headers: Fields): ResponseHeader[] =>
    Object.entries(headers).map(([name, type]): ResponseHeader => {
      const path = `operations.${operation}.responseHeaders.${name}`;
      const inner = unwrap(type.def);
      if (inner.nullable) fail(`${path}: response headers cannot be nullable; use t.optional`);
      const doc = fieldMeta(inner.def).doc;
      const wire = inner.wire === undefined || inner.wire === name ? {} : { wire: inner.wire };
      return { name, ...wire, type: toNode(inner.def, path), optional: inner.optional, ...(doc === undefined ? {} : { doc }) };
    });

  const toParts = (parts: Readonly<Record<string, MultipartPartDef>>): MultipartPart[] =>
    Object.entries(parts).map(([name, part]): MultipartPart => ({
      name,
      file: part.kind === "file",
      optional: part.optional === true,
      ...(part.contentType === undefined ? {} : { contentType: part.contentType }),
      ...(part.doc === undefined ? {} : { doc: part.doc }),
    }));

  const toError = (status: string, error: string | ErrorSpec, path: string): ErrorResponse => {
    if (typeof error === "string") return { status: Number(status), name: error };
    return { status: Number(status), name: error.name, ...(error.type === undefined ? {} : { type: toNode(error.type.def, path) }) };
  };

  const toOperation = ([name, operation]: readonly [string, OperationDef]): Operation => {
    const { spec } = operation;
    const base = `operations.${name}`;
    if (spec.form !== undefined && spec.body !== undefined) fail(`${base}: an operation has either a body or a form, not both`);
    const bodyDef = (spec.form ?? spec.body)?.def;
    const returned = spec.returns === undefined ? undefined : unwrapResult(spec.returns.def, `${base}.returns`);
    return {
      name,
      method: operation.method,
      path: operation.path,
      params: toParams(name, spec),
      ...(bodyDef === undefined ? {} : { body: toNode(bodyDef, `${base}.body`) }),
      ...(spec.form === undefined ? {} : { form: true as const }),
      ...(spec.contentType === undefined ? {} : { contentType: spec.contentType }),
      ...(bodyDef?.kind === "primitive" && bodyDef.parts !== undefined ? { multipart: toParts(bodyDef.parts) } : {}),
      ...(returned === undefined ? {} : { returns: toNode(returned.def, `${base}.returns`) }),
      ...(returned?.nullable === true ? { returnsNullable: true } : {}),
      ...(returned?.optional === true ? { returnsOptional: true } : {}),
      ...(spec.accept === undefined ? {} : { accept: spec.accept }),
      ...(spec.responseHeaders === undefined || Object.keys(spec.responseHeaders).length === 0 ? {} : { responseHeaders: toResponseHeaders(name, spec.responseHeaders) }),
      errors: Object.entries(spec.errors ?? {}).map(([status, error]) => toError(status, error, `${base}.errors.${status}`)),
      stability: spec.stability ?? "stable",
      ...operationAuth(name, spec),
      ...(spec.paginate === undefined ? {} : { paginate: spec.paginate }),
      ...(spec.events === undefined ? {} : { events: toNode(spec.events.def, `${base}.events`) }),
      ...(spec.wait === undefined ? {} : { wait: spec.wait }),
      ...(spec.since === undefined ? {} : { since: spec.since }),
      ...(spec.doc === undefined ? {} : { doc: spec.doc }),
      ...(spec.deprecated === undefined ? {} : { deprecated: spec.deprecated }),
    };
  };

  const toMiddleware = (entry: MiddlewareDef): Middleware => ({
    name: entry.name,
    config: Object.entries(entry.config).map(([key, type]) => {
      const field = toField(key, type.def, `middlewares.${entry.name}.${key}`);
      const inner = unwrap(type.def).def;
      return inner.kind === "primitive" && inner.credential === true ? { ...field, credential: true as const } : field;
    }),
    ...(entry.doc === undefined ? {} : { doc: entry.doc }),
    ...(entry.auth === true ? { auth: true as const } : {}),
  });

  const use = useMiddleware(definition.use);
  sdkWideNames = use;
  (definition.types ?? []).forEach((type, index) => {
    if (type.def.kind !== "model" && type.def.kind !== "union") fail(`types[${index}]: only models and unions can be listed in types`);
    else register(type.def);
  });
  const operations = Object.entries(definition.operations).map(toOperation);
  const middlewareIr = [...middlewares.values()].map(toMiddleware).sort(byName);

  const webhooks = Object.entries(definition.webhooks ?? {}).map(([name, entry]) => ({
    name,
    payload: toNode(entry.payload.def, `webhooks.${name}.payload`),
    signature: entry.signature,
    ...(entry.doc === undefined ? {} : { doc: entry.doc }),
  }));

  const logic = (definition.logic ?? []).map((entry) => ({
    name: entry.name,
    input: Object.entries(entry.input).map(([key, type]) => toField(key, type.def, `logic.${entry.name}.input.${key}`)),
    returns: toNode(entry.returns.def, `logic.${entry.name}.returns`),
    ...(entry.doc === undefined ? {} : { doc: entry.doc }),
  }));

  // Generators always emit a server table; a logic-only package that names no server gets one that cannot be reached.
  const servers = definition.servers ?? (operations.length === 0 && webhooks.length === 0 ? { [LOGIC_ONLY_SERVER.name]: LOGIC_ONLY_SERVER.url } : {});

  const ir: Ir = {
    irVersion: 0,
    name: definition.name,
    ...(definition.doc === undefined ? {} : { doc: definition.doc }),
    servers: Object.entries(servers).map(([name, url]) => ({ name, url })),
    defaultServer: definition.defaultServer ?? Object.keys(servers)[0] ?? "",
    use,
    middlewares: middlewareIr,
    types: [...types.values()].sort(byName),
    operations,
    ...(webhooks.length === 0 ? {} : { webhooks }),
    ...(logic.length === 0 ? {} : { logic }),
    ...(definition.apiVersions === undefined ? {} : { apiVersions: { header: definition.apiVersions.header, values: [...definition.apiVersions.values] } }),
  };

  const issues = validateIr(ir);
  if (issues.length > 0) throw new ExtractError(issues);

  const sources = [...middlewares.values()].sort(byName).map((entry): [string, string] => [entry.name, entry.fn.toString()]);
  const logicSources = new Map((definition.logic ?? []).map((entry): [string, string] => [entry.name, entry.fn.toString()]));
  return { ir, middlewareSources: new Map(sources), logicSources };
}
