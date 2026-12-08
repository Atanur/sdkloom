// Compares two API surfaces (api.json) and classifies every change per language.
// A change can break one language and not another: path parameters are positional in Python and Java but named in
// TypeScript, and Java exposes optional fields as Optional<T>, so making one required changes its accessor type.

import { paramWireName, wireName, type Field, type Ir, type NamedType, type Operation, type Pagination, type Param, type Stability, type TypeNode } from "@sdkloom/ir";

export const LANGUAGES = ["typescript", "python", "java", "go", "rust", "csharp"] as const;
export type Language = (typeof LANGUAGES)[number];
export type Bump = "major" | "minor" | "patch";

export interface Change {
  /** Rule id, e.g. "FIELD-REMOVED". */
  readonly rule: string;
  /** Where, e.g. "types.Pet.name" or "operations.getPet.params.expand". */
  readonly path: string;
  readonly message: string;
  readonly bump: Readonly<Record<Language, Bump>>;
}

const all = (bump: Bump): Record<Language, Bump> => ({ typescript: bump, python: bump, java: bump, go: bump, rust: bump, csharp: bump });
const RANK: Readonly<Record<Bump, number>> = { patch: 0, minor: 1, major: 2 };
/** A stability level is a promise: a lower one withdraws it. */
const PROMISE: Readonly<Record<Stability, number>> = { experimental: 0, beta: 1, stable: 2 };

/** The bump a set of changes needs: in one language, or the largest across all of them (lockstep versioning). */
/** The release a set of changes needs, in one language or the strongest over several (all of them by default). */
export function bumpOf(changes: readonly Change[], language: Language | readonly Language[] = LANGUAGES): Bump {
  const languages: readonly Language[] = typeof language === "string" ? [language] : language;
  let result: Bump = "patch";
  for (const change of changes) {
    for (const candidate of languages) {
      if (RANK[change.bump[candidate]] > RANK[result]) result = change.bump[candidate];
    }
  }
  return result;
}

/** 1.4.2 + minor → 1.5.0. Before 1.0.0 a breaking change bumps the minor and anything else the patch. */
export function nextVersion(version: string, bump: Bump): string {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (match === null) throw new Error(`version "${version}" is not x.y.z`);
  const [major, minor, patch] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const effective: Bump = major === 0 ? (bump === "major" ? "minor" : "patch") : bump;
  if (effective === "major") return `${major + 1}.0.0`;
  if (effective === "minor") return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

/** JSON with sorted keys, so api.json (canonical) and a fresh IR compare equal. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function same(a: unknown, b: unknown): boolean {
  return stable(a) === stable(b);
}

function byName<T extends { readonly name: string }>(items: readonly T[]): Map<string, T> {
  return new Map(items.map((item) => [item.name, item]));
}

function describe(node: TypeNode): string {
  switch (node.kind) {
    case "primitive":
      return node.name;
    case "enum":
      return `enum(${node.values.join("|")})`;
    case "list":
      return `list<${describe(node.item)}>`;
    case "map":
      return `map<${describe(node.value)}>`;
    case "ref":
      return node.name;
    default:
      return node.kind;
  }
}

/** Named types reachable from what callers send (params, bodies, config) and from what they receive. */
function positions(ir: Ir): { readonly request: Set<string>; readonly response: Set<string> } {
  const walk = (node: TypeNode | undefined, into: Set<string>): void => {
    if (node === undefined) return;
    if (node.kind === "list") return walk(node.item, into);
    if (node.kind === "map") return walk(node.value, into);
    if (node.kind !== "ref" || into.has(node.name)) return;
    into.add(node.name);
    const named = ir.types.find((candidate) => candidate.name === node.name)?.type;
    if (named?.kind === "object") named.fields.forEach((item) => walk(item.type, into));
    if (named?.kind === "union") named.variants.forEach((variant) => walk({ kind: "ref", name: variant.type }, into));
    if (named?.kind === "oneOf") named.variants.forEach((variant) => walk(variant, into));
  };
  const request = new Set<string>();
  const response = new Set<string>();
  ir.operations.forEach((operation) => {
    operation.params.forEach((param) => walk(param.type, request));
    walk(operation.body, request);
    walk(operation.returns, response);
    walk(operation.events, response);
    operation.errors.forEach((error) => walk(error.type, response));
  });
  ir.middlewares.forEach((entry) => entry.config.forEach((item) => walk(item.type, request)));
  // A webhook payload is decoded like a response.
  (ir.webhooks ?? []).forEach((hook) => walk(hook.payload, response));
  return { request, response };
}

class Differ {
  readonly changes: Change[] = [];
  private readonly before: Ir;
  private readonly after: Ir;
  private readonly used: { readonly request: Set<string>; readonly response: Set<string> };

  constructor(before: Ir, after: Ir) {
    this.before = before;
    this.after = after;
    const old = positions(before);
    const now = positions(after);
    this.used = { request: new Set([...old.request, ...now.request]), response: new Set([...old.response, ...now.response]) };
  }

  private add(rule: string, path: string, message: string, bump: Record<Language, Bump>): void {
    this.changes.push({ rule, path, message, bump });
  }

  run(): Change[] {
    this.name();
    this.servers();
    this.middlewares();
    this.middlewareList("use", this.before.use, this.after.use, "every operation");
    this.types();
    this.operations();
    this.webhooks();
    this.logic();
    this.apiVersions();
    return this.changes;
  }

  /** The SDK's name is the generated client's name in every language. */
  private name(): void {
    if (this.before.name !== this.after.name) this.add("NAME-CHANGED", "name", `the SDK is now called ${this.after.name} instead of ${this.before.name}`, all("major"));
  }

  /** The middleware of a scope (the SDK or one operation), in the order they run. */
  private middlewareList(path: string, before: readonly string[], after: readonly string[], scope: string): void {
    before.forEach((name) => {
      if (!after.includes(name)) this.add("MIDDLEWARE-REMOVED", `${path}.${name}`, `middleware ${name} is no longer applied to ${scope}`, all("major"));
    });
    after.forEach((name) => {
      if (!before.includes(name)) this.add("MIDDLEWARE-ADDED", `${path}.${name}`, `middleware ${name} is now applied to ${scope}`, all("minor"));
    });
    const kept = after.filter((name) => before.includes(name));
    if (kept.length > 0 && kept.join("\n") !== before.join("\n")) this.add("MIDDLEWARE-REORDERED", path, `the middleware of ${scope} runs in another order`, all("minor"));
  }

  private servers(): void {
    const old = byName(this.before.servers);
    const now = byName(this.after.servers);
    old.forEach((server, name) => {
      const next = now.get(name);
      if (next === undefined) this.add("SERVER-REMOVED", `servers.${name}`, `server ${name} was removed`, all("major"));
      else if (next.url !== server.url) this.add("SERVER-URL-CHANGED", `servers.${name}`, `server ${name} moved from ${server.url} to ${next.url}`, all("minor"));
    });
    now.forEach((_, name) => {
      if (!old.has(name)) this.add("SERVER-ADDED", `servers.${name}`, `server ${name} was added`, all("minor"));
    });
    if (this.before.defaultServer !== this.after.defaultServer) {
      this.add("DEFAULT-SERVER-CHANGED", "defaultServer", `the default server is now ${this.after.defaultServer} instead of ${this.before.defaultServer}`, all("major"));
    }
  }

  private middlewares(): void {
    const old = byName(this.before.middlewares);
    const now = byName(this.after.middlewares);
    old.forEach((entry, name) => {
      const next = now.get(name);
      if (next === undefined) {
        entry.config.forEach((item) => this.add("CONFIG-REMOVED", `middlewares.${name}.config.${item.name}`, `client option ${item.name} was removed`, all("major")));
        return;
      }
      this.fields(`middlewares.${name}.config`, entry.config, next.config, true, false, "client option");
    });
    now.forEach((entry, name) => {
      if (old.has(name)) return;
      entry.config.forEach((item) =>
        this.add("CONFIG-ADDED", `middlewares.${name}.config.${item.name}`, `client option ${item.name} was added`, all(item.optional ? "minor" : "major")),
      );
    });
  }

  private types(): void {
    const old = byName(this.before.types);
    const now = byName(this.after.types);
    old.forEach((named, name) => {
      const next = now.get(name);
      if (next === undefined) {
        this.add("TYPE-REMOVED", `types.${name}`, `type ${name} was removed`, all("major"));
        return;
      }
      this.type(named, next);
    });
    now.forEach((named, name) => {
      if (!old.has(name)) this.add("TYPE-ADDED", `types.${name}`, `type ${name} was added`, all("minor"));
      else if (named.deprecated !== undefined && old.get(name)?.deprecated === undefined) this.add("TYPE-DEPRECATED", `types.${name}`, `type ${name} is deprecated: ${named.deprecated}`, all("minor"));
    });
  }

  private type(before: NamedType, after: NamedType): void {
    const path = `types.${before.name}`;
    const a = before.type;
    const b = after.type;
    if (a.kind !== b.kind) {
      this.add("TYPE-KIND-CHANGED", path, `${before.name} changed from ${a.kind} to ${b.kind}`, all("major"));
      return;
    }
    if (a.kind === "object" && b.kind === "object") {
      this.fields(path, a.fields, b.fields, this.used.request.has(before.name), this.used.response.has(before.name), "field");
    } else if (a.kind === "union" && b.kind === "union") {
      if (a.discriminator !== b.discriminator) this.add("DISCRIMINATOR-CHANGED", path, `${before.name} is told apart by "${b.discriminator}" instead of "${a.discriminator}"`, all("major"));
      const oldTags = new Map(a.variants.map((variant) => [variant.tag, variant.type]));
      const newTags = new Map(b.variants.map((variant) => [variant.tag, variant.type]));
      oldTags.forEach((type, tag) => {
        const next = newTags.get(tag);
        if (next === undefined) this.add("VARIANT-REMOVED", `${path}.${tag}`, `variant ${tag} of ${before.name} was removed`, all("major"));
        else if (next !== type) this.add("VARIANT-CHANGED", `${path}.${tag}`, `variant ${tag} of ${before.name} is now ${next} instead of ${type}`, all("major"));
      });
      newTags.forEach((_, tag) => {
        if (!oldTags.has(tag)) this.add("VARIANT-ADDED", `${path}.${tag}`, `variant ${tag} was added to ${before.name}`, all("minor"));
      });
    } else if (!same(a, b)) {
      this.add("TYPE-CHANGED", path, `${before.name} changed`, all("major"));
    }
  }

  /** Fields of a model or a middleware's config; request fields are what callers set, response fields what they read. */
  private fields(path: string, before: readonly Field[], after: readonly Field[], request: boolean, response: boolean, noun: string): void {
    const old = byName(before);
    const now = byName(after);
    old.forEach((field, name) => {
      const next = now.get(name);
      const at = `${path}.${name}`;
      if (next === undefined) {
        this.add(noun === "field" ? "FIELD-REMOVED" : "CONFIG-REMOVED", at, `${noun} ${name} was removed`, all("major"));
        return;
      }
      this.fieldChange(at, field, next, request, response);
    });
    // Python models are dataclasses: required fields first, then optional ones, and callers may construct them
    // positionally. A new field placed before an existing one, or a changed order, moves positional arguments.
    const pythonOrder = (fields: readonly Field[]): string[] => [...fields.filter((item) => !item.optional), ...fields.filter((item) => item.optional)].map((item) => item.name);
    const oldOrder = pythonOrder(before);
    const newOrder = pythonOrder(after);
    const common = newOrder.filter((name) => old.has(name));
    const lastCommon = common.length === 0 ? -1 : newOrder.indexOf(common[common.length - 1] ?? "");
    now.forEach((field, name) => {
      if (old.has(name)) return;
      const at = `${path}.${name}`;
      const needed = !field.optional && (request || noun !== "field");
      const shifts = noun === "field" && newOrder.indexOf(name) < lastCommon;
      // Rust callers build request models with struct literals, which must name every field.
      const bump = { ...all(needed ? "major" : "minor"), ...(request && noun === "field" ? { rust: "major" as const } : {}) };
      this.add(noun === "field" ? "FIELD-ADDED" : "CONFIG-ADDED", at, `${noun} ${name} was added${field.optional ? " (optional)" : ""}${shifts ? " before existing fields" : ""}`, shifts ? { ...bump, python: "major" } : bump);
    });
    if (noun === "field" && common.join(",") !== oldOrder.filter((name) => now.has(name)).join(",")) {
      this.add("FIELD-REORDERED", path, `the fields of ${path.split(".").pop() ?? path} are in a different order`, { typescript: "patch", python: "major", java: "patch", go: "patch", rust: "patch", csharp: "patch" });
    }
  }

  private fieldChange(at: string, before: Field, after: Field, request: boolean, response: boolean): void {
    this.typeChanged("FIELD-TYPE-CHANGED", at, before.type, after.type, request, response, (old, now) => `${at} is now ${describe(now)} instead of ${describe(old)}`);
    // The JSON name is behaviour: requests would send, and responses would be read from, another key.
    if (wireName(before) !== wireName(after)) this.add("FIELD-WIRE-CHANGED", at, `${at} is now sent as ${wireName(after)} instead of ${wireName(before)}`, all("major"));
    if (before.optional && !after.optional) {
      // Callers reading a response field gain a guarantee; Java's accessor changes from Optional<T> to T, Go's field
      // from sdkruntime.Opt[T] to T, Rust's from Option<T> to T and C#'s from T? to T.
      const bump: Record<Language, Bump> = request ? all("major") : { typescript: "minor", python: "minor", java: response ? "major" : "minor", go: "major", rust: "major", csharp: "major" };
      this.add("FIELD-REQUIRED", at, `${at} is now required`, bump);
    }
    if (!before.optional && after.optional) {
      // Readers must now handle absence; in Python a field that becomes optional also moves after the required ones.
      // Go's field type changes from T to sdkruntime.Opt[T], Rust's from T to Option<T> and C#'s from T to T? either way.
      const bump: Record<Language, Bump> = response ? all("major") : { typescript: "minor", python: "major", java: "minor", go: "major", rust: "major", csharp: "major" };
      this.add("FIELD-OPTIONAL", at, `${at} may now be absent`, bump);
    }
    // Go's field type changes between T and *T, Rust's between T and Option<T>, C#'s between T and T?, either way.
    if (!before.nullable && after.nullable) this.add("FIELD-NULLABLE", at, `${at} may now be null`, { ...all(response ? "major" : "minor"), go: "major", rust: "major", csharp: "major" });
    if (before.nullable && !after.nullable) this.add("FIELD-NOT-NULLABLE", at, `${at} can no longer be null`, { ...all(request ? "major" : "minor"), go: "major", rust: "major", csharp: "major" });
    if (after.deprecated !== undefined && before.deprecated === undefined) this.add("FIELD-DEPRECATED", at, `${at} is deprecated: ${after.deprecated}`, all("minor"));
  }

  private operations(): void {
    const old = byName(this.before.operations);
    const now = byName(this.after.operations);
    old.forEach((operation, name) => {
      const next = now.get(name);
      if (next === undefined) {
        const note = operation.deprecated === undefined ? " without being deprecated first" : "";
        this.add("OPERATION-REMOVED", `operations.${name}`, `operation ${name} was removed${note}`, all("major"));
        return;
      }
      this.operation(operation, next);
    });
    now.forEach((_, name) => {
      if (!old.has(name)) this.add("OPERATION-ADDED", `operations.${name}`, `operation ${name} was added`, all("minor"));
    });
  }

  /** A new version is something more to pin; a removed one breaks clients pinned to it. */
  private apiVersions(): void {
    const before = this.before.apiVersions;
    const after = this.after.apiVersions;
    if (before === undefined && after !== undefined) {
      this.add("API-VERSIONS-ADDED", "apiVersions", `clients can now pin an API version, sent in the ${after.header} header`, all("minor"));
      return;
    }
    if (before !== undefined && after === undefined) {
      this.add("API-VERSIONS-REMOVED", "apiVersions", `clients can no longer pin an API version`, all("major"));
      return;
    }
    if (before === undefined || after === undefined) return;
    if (before.header !== after.header) this.add("API-VERSION-HEADER-CHANGED", "apiVersions.header", `the API version is now sent in the ${after.header} header instead of ${before.header}`, all("minor"));
    const old = before.values;
    const now = after.values;
    now.filter((value) => !old.includes(value)).forEach((value) => this.add("API-VERSION-ADDED", "apiVersions", `API version ${value} was added${value === now.at(-1) ? " and is the new default" : ""}`, all("minor")));
    old.filter((value) => !now.includes(value)).forEach((value) => this.add("API-VERSION-REMOVED", "apiVersions", `API version ${value} was removed`, all("major")));
  }

  private webhooks(): void {
    const old = byName(this.before.webhooks ?? []);
    const now = byName(this.after.webhooks ?? []);
    old.forEach((hook, name) => {
      const next = now.get(name);
      const path = `webhooks.${name}`;
      if (next === undefined) {
        this.add("WEBHOOK-REMOVED", path, `webhook ${name} was removed, with its verify function`, all("major"));
        return;
      }
      this.typeChanged("WEBHOOK-PAYLOAD-CHANGED", `${path}.payload`, hook.payload, next.payload, false, true, (old, now) => `webhook ${name} now reads ${describe(now)} instead of ${describe(old)}`);
      // The API signs differently: the SDK must follow, and webhooks signed the old way stop verifying.
      if (!same(hook.signature, next.signature)) this.add("WEBHOOK-SIGNATURE-CHANGED", `${path}.signature`, `webhook ${name} is now verified differently (header ${next.signature.header}, signed ${next.signature.signed}); webhooks signed the old way stop verifying`, all("major"));
    });
    now.forEach((_, name) => {
      if (!old.has(name)) this.add("WEBHOOK-ADDED", `webhooks.${name}`, `webhook ${name} was added, with a function that verifies it`, all("minor"));
    });
  }

  /** Logic functions are called by SDK users directly: removing one or changing its inputs or result breaks them. */
  private logic(): void {
    const old = byName(this.before.logic ?? []);
    const now = byName(this.after.logic ?? []);
    old.forEach((entry, name) => {
      const next = now.get(name);
      const path = `logic.${name}`;
      if (next === undefined) {
        this.add("LOGIC-REMOVED", path, `logic function ${name} was removed`, all("major"));
        return;
      }
      const signature = (fn: typeof entry): string => `(${fn.input.map((field) => `${field.name}: ${describe(field.type)}`).join(", ")}) → ${describe(fn.returns)}`;
      if (!same(entry.input, next.input) || !same(entry.returns, next.returns)) {
        this.add("LOGIC-SIGNATURE-CHANGED", path, `logic function ${name} is now ${signature(next)} instead of ${signature(entry)}`, all("major"));
      }
    });
    now.forEach((_, name) => {
      if (!old.has(name)) this.add("LOGIC-ADDED", `logic.${name}`, `logic function ${name} was added`, all("minor"));
    });
  }

  private operation(before: Operation, after: Operation): void {
    const path = `operations.${before.name}`;
    if (before.method !== after.method || before.path.replace(/\{(\+?)[^}]+\}/g, "{$1}") !== after.path.replace(/\{(\+?)[^}]+\}/g, "{$1}")) {
      this.add("ENDPOINT-CHANGED", path, `${before.name} now calls ${after.method} ${after.path} instead of ${before.method} ${before.path}`, all("minor"));
    }
    if (after.deprecated !== undefined && before.deprecated === undefined) this.add("OPERATION-DEPRECATED", path, `${before.name} is deprecated: ${after.deprecated}`, all("minor"));
    if (before.stability !== after.stability) this.add("STABILITY-CHANGED", `${path}.stability`, `${before.name} is now ${after.stability} instead of ${before.stability}`, all(PROMISE[after.stability] < PROMISE[before.stability] ? "major" : "minor"));
    this.middlewareList(`${path}.use`, before.use, after.use, before.name);
    this.pathParams(path, before, after);
    this.namedParams(path, before.params.filter((param) => param.in !== "path"), after.params.filter((param) => param.in !== "path"));
    this.body(path, before.body, after.body);
    this.returns(path, before.returns, after.returns);
    this.nullableResult(path, before, after);
    this.events(path, before.events, after.events);
    this.http(path, before, after);
    this.wait(path, before, after);
    if (before.since !== after.since) {
      const values = this.after.apiVersions?.values ?? [];
      const later = after.since !== undefined && (before.since === undefined || values.indexOf(after.since) > values.indexOf(before.since));
      this.add("SINCE-CHANGED", `${path}.since`, `${before.name} is available from API version ${after.since ?? "the first"} instead of ${before.since ?? "the first"}`, all(later ? "major" : "minor"));
    }
    this.pagination(path, before, after);
    const oldErrors = new Map(before.errors.map((error) => [error.status, error]));
    const newErrors = new Map(after.errors.map((error) => [error.status, error]));
    oldErrors.forEach((error, status) => {
      const next = newErrors.get(status);
      if (next === undefined) this.add("ERROR-REMOVED", `${path}.errors.${status}`, `${error.name} (HTTP ${status}) is no longer raised by ${before.name}`, all("major"));
      else if (next.name !== error.name) this.add("ERROR-RENAMED", `${path}.errors.${status}`, `HTTP ${status} raises ${next.name} instead of ${error.name}`, all("major"));
      else if (error.type !== undefined && next.type !== undefined) {
        this.typeChanged("ERROR-BODY-CHANGED", `${path}.errors.${status}`, error.type, next.type, false, true, () => `the body of ${error.name} changed`);
      } else if (!same(error.type, next.type)) this.add("ERROR-BODY-CHANGED", `${path}.errors.${status}`, `the body of ${error.name} changed`, all("major"));
    });
    newErrors.forEach((error, status) => {
      if (!oldErrors.has(status)) this.add("ERROR-ADDED", `${path}.errors.${status}`, `${before.name} raises ${error.name} for HTTP ${status}`, all("minor"));
    });
  }

  private pathParams(path: string, before: Operation, after: Operation): void {
    const old = before.params.filter((param) => param.in === "path");
    const now = after.params.filter((param) => param.in === "path");
    if (old.length !== now.length) {
      this.add("PATH-PARAMS-CHANGED", `${path}.params`, `${before.name} takes ${now.length} path parameters instead of ${old.length}`, all("major"));
      return;
    }
    const oldNames = old.map((param) => param.name);
    const newNames = now.map((param) => param.name);
    if (same(oldNames, newNames)) {
      old.forEach((param, index) => this.paramType(path, param, now[index]));
      return;
    }
    if (same([...oldNames].sort(), [...newNames].sort())) {
      // TypeScript passes path parameters by name; Python and Java callers usually pass them in order.
      this.add("PATH-PARAMS-REORDERED", `${path}.params`, `${before.name} takes its path parameters in the order ${newNames.join(", ")}`, { typescript: "patch", python: "major", java: "major", go: "major", rust: "major", csharp: "major" });
      return;
    }
    old.forEach((param, index) => {
      const next = now[index];
      if (next === undefined) return;
      if (next.name !== param.name) {
        // Python and C# callers may pass path parameters by name (get_pet(id="1"), GetPetAsync(id: "1")); Java only by position.
        this.add("PATH-PARAM-RENAMED", `${path}.params.${param.name}`, `path parameter ${param.name} is now called ${next.name}`, { typescript: "major", python: "major", java: "patch", go: "patch", rust: "patch", csharp: "major" });
      }
      this.paramType(path, param, next);
    });
  }

  private paramType(path: string, before: Param, after: Param | undefined): void {
    // A path parameter's wire name only matches the path template, so it never reaches the server.
    if (after !== undefined && before.in !== "path" && after.in !== "path" && paramWireName(before) !== paramWireName(after)) {
      // The wire name is behaviour: the query parameter or header would be sent under another name.
      this.add("PARAM-WIRE-CHANGED", `${path}.params.${before.name}`, `parameter ${before.name} is now sent as ${paramWireName(after)} instead of ${paramWireName(before)}`, all("major"));
    }
    if (after !== undefined) {
      this.typeChanged("PARAM-TYPE-CHANGED", `${path}.params.${before.name}`, before.type, after.type, true, false, (old, now) => `parameter ${before.name} is now ${describe(now)} instead of ${describe(old)}`);
    }
  }

  private namedParams(path: string, before: readonly Param[], after: readonly Param[]): void {
    const old = byName(before);
    const now = byName(after);
    old.forEach((param, name) => {
      const next = now.get(name);
      const at = `${path}.params.${name}`;
      if (next === undefined) {
        this.add("PARAM-REMOVED", at, `parameter ${name} was removed`, all("major"));
        return;
      }
      this.paramType(path, param, next);
      if (param.optional && !next.optional) this.add("PARAM-REQUIRED", at, `parameter ${name} is now required`, all("major"));
      if (!param.optional && next.optional) this.add("PARAM-OPTIONAL", at, `parameter ${name} is now optional`, all("minor"));
      if (param.in !== next.in) this.add("PARAM-MOVED", at, `parameter ${name} is now sent in the ${next.in} instead of the ${param.in}`, all("minor"));
    });
    // The first query or header parameter gives the Go, Rust and C# methods a new params argument: callers break.
    // The first adds a params argument to the Go, Rust and C# methods. Rust callers build that params struct with a
    // struct literal that names every field, so any new parameter breaks them.
    const firstNamed = old.size === 0 ? { go: "major" as const, rust: "major" as const, csharp: "major" as const } : { rust: "major" as const };
    now.forEach((param, name) => {
      if (!old.has(name)) this.add("PARAM-ADDED", `${path}.params.${name}`, `parameter ${name} was added${param.optional ? " (optional)" : ""}`, { ...all(param.optional ? "minor" : "major"), ...firstNamed });
    });
  }

  /** paginate adds the <name>All iterator; its item type comes from the items field. */
  private pagination(path: string, before: Operation, after: Operation): void {
    const old = before.paginate;
    const now = after.paginate;
    if (old === undefined && now !== undefined) this.add("PAGINATION-ADDED", `${path}.paginate`, `${before.name} can be iterated item by item (${before.name}All)`, all("minor"));
    else if (old !== undefined && now === undefined) this.add("PAGINATION-REMOVED", `${path}.paginate`, `${before.name}All, the iterator over every item, was removed`, all("major"));
    else if (old !== undefined && now !== undefined && !same(old, now)) {
      // Another items field changes what the iterator yields; another cursor or parameter only how it fetches.
      this.add("PAGINATION-CHANGED", `${path}.paginate`, `${before.name}All now pages by ${describePagination(now)} instead of ${describePagination(old)}`, all(old.items === now.items ? "minor" : "major"));
    }
  }

  private body(path: string, before: TypeNode | undefined, after: TypeNode | undefined): void {
    if (before === undefined && after !== undefined) this.add("BODY-ADDED", `${path}.body`, "the operation now takes a body", all("major"));
    else if (before !== undefined && after === undefined) this.add("BODY-REMOVED", `${path}.body`, "the operation no longer takes a body", all("major"));
    else if (before !== undefined && after !== undefined) {
      this.typeChanged("BODY-CHANGED", `${path}.body`, before, after, true, false, (old, now) => `the body is now ${describe(now)} instead of ${describe(old)}`);
    }
  }

  /**
   * How the operation talks HTTP besides its types: the encoding and media types of the body and result, whether the
   * result may be absent, the typed response headers and the named multipart parts.
   */
  private http(path: string, before: Operation, after: Operation): void {
    const name = before.name;
    if ((before.form ?? false) !== (after.form ?? false)) this.add("BODY-ENCODING-CHANGED", `${path}.form`, `${name} now sends its body ${after.form === true ? "as a form (application/x-www-form-urlencoded)" : "as JSON"}`, all("major"));
    if (before.contentType !== after.contentType) this.add("CONTENT-TYPE-CHANGED", `${path}.contentType`, `${name} now sends its body as ${after.contentType ?? "the default media type"} instead of ${before.contentType ?? "the default"}`, all("major"));
    if (before.accept !== after.accept) this.add("ACCEPT-CHANGED", `${path}.accept`, `${name} now asks for ${after.accept ?? "the default media type"} instead of ${before.accept ?? "the default"}`, all("major"));
    // A result that may now be absent breaks callers that read it; one that is now always there does not.
    if ((before.returnsOptional ?? false) !== (after.returnsOptional ?? false)) {
      this.add("RETURNS-OPTIONAL-CHANGED", `${path}.returnsOptional`, `the result of ${name} ${after.returnsOptional === true ? "may now be absent (204 No Content or an empty body)" : "is now always present"}`, all(after.returnsOptional === true ? "major" : "minor"));
    }
    this.responseHeaders(path, before, after);
    this.multipartParts(path, before, after);
  }

  private responseHeaders(path: string, before: Operation, after: Operation): void {
    const old = byName(before.responseHeaders ?? []);
    const now = byName(after.responseHeaders ?? []);
    old.forEach((header, headerName) => {
      const next = now.get(headerName);
      const at = `${path}.responseHeaders.${headerName}`;
      if (next === undefined) this.add("RESPONSE-HEADER-REMOVED", at, `response header ${headerName} is no longer handed over`, all("major"));
      else if (!same(header, next)) this.add("RESPONSE-HEADER-CHANGED", at, `response header ${headerName} changed (${describe(header.type)}${header.optional ? ", optional" : ""} → ${describe(next.type)}${next.optional ? ", optional" : ""})`, all("major"));
    });
    now.forEach((_, headerName) => {
      if (!old.has(headerName)) this.add("RESPONSE-HEADER-ADDED", `${path}.responseHeaders.${headerName}`, `response header ${headerName} is now handed over`, all("minor"));
    });
  }

  private multipartParts(path: string, before: Operation, after: Operation): void {
    if (before.multipart === undefined && after.multipart === undefined) return;
    if (before.multipart === undefined || after.multipart === undefined) {
      // Naming the parts starts refusing forms that do not match; dropping the names accepts more.
      this.add("MULTIPART-PARTS-CHANGED", `${path}.multipart`, after.multipart === undefined ? `${before.name} no longer checks the parts of its form` : `${before.name} now only accepts the parts ${after.multipart.map((part) => part.name).join(", ")}`, all(after.multipart === undefined ? "minor" : "major"));
      return;
    }
    const old = byName(before.multipart);
    const now = byName(after.multipart);
    old.forEach((part, partName) => {
      const next = now.get(partName);
      const at = `${path}.multipart.${partName}`;
      if (next === undefined) this.add("MULTIPART-PART-REMOVED", at, `part ${partName} is no longer accepted`, all("major"));
      else if (part.file !== next.file) this.add("MULTIPART-PART-CHANGED", at, `part ${partName} is now ${next.file ? "a file" : "a text field"}`, all("major"));
      else if (part.optional && !next.optional) this.add("MULTIPART-PART-REQUIRED", at, `part ${partName} is now required`, all("major"));
      else if (!part.optional && next.optional) this.add("MULTIPART-PART-OPTIONAL", at, `part ${partName} is now optional`, all("minor"));
    });
    now.forEach((part, partName) => {
      if (!old.has(partName)) this.add("MULTIPART-PART-ADDED", `${path}.multipart.${partName}`, `part ${partName} was added${part.optional ? " (optional)" : ""}`, all(part.optional ? "minor" : "major"));
    });
  }

  /** <name>AndWait comes and goes with wait; another poll operation, field or timing changes only how it waits. */
  private wait(path: string, before: Operation, after: Operation): void {
    if (before.wait === undefined && after.wait !== undefined) this.add("WAIT-ADDED", `${path}.wait`, `${before.name}AndWait waits until the work is done`, all("minor"));
    else if (before.wait !== undefined && after.wait === undefined) this.add("WAIT-REMOVED", `${path}.wait`, `${before.name}AndWait was removed`, all("major"));
    else if (before.wait !== undefined && after.wait !== undefined && !same(before.wait, after.wait)) {
      this.add("WAIT-CHANGED", `${path}.wait`, `${before.name}AndWait now polls ${after.wait.poll} until ${after.wait.field} is ${after.wait.done.join(" or ")}`, all("minor"));
    }
  }

  /** An event stream is a different result in every language: any change to it breaks callers. */
  private events(path: string, before: TypeNode | undefined, after: TypeNode | undefined): void {
    if (before === undefined && after !== undefined) this.add("EVENTS-ADDED", `${path}.events`, `the operation now streams ${describe(after)} events`, all("major"));
    else if (before !== undefined && after === undefined) this.add("EVENTS-REMOVED", `${path}.events`, "the operation no longer streams events", all("major"));
    else if (before !== undefined && after !== undefined) {
      this.typeChanged("EVENTS-CHANGED", `${path}.events`, before, after, false, true, (old, now) => `the operation streams ${describe(now)} events instead of ${describe(old)}`);
    }
  }

  /** A result that may now be null breaks callers that read it; one that no longer can is a change of type in Go, Rust and C#. */
  private nullableResult(path: string, before: Operation, after: Operation): void {
    if (before.returns === undefined || after.returns === undefined) return;
    const was = before.returnsNullable === true;
    const is = after.returnsNullable === true;
    const at = `${path}.returns`;
    if (!was && is) this.add("RETURNS-NULLABLE", at, `${before.name} may now return null`, all("major"));
    if (was && !is) this.add("RETURNS-NOT-NULLABLE", at, `${before.name} can no longer return null`, { ...all("minor"), go: "major", rust: "major", csharp: "major" });
  }

  private returns(path: string, before: TypeNode | undefined, after: TypeNode | undefined): void {
    // Java and C# change the method's return type (binary incompatible) and Go's method goes from `error` to `(T, error)`;
    // TypeScript and Python callers that ignored the result keep working.
    if (before === undefined && after !== undefined) this.add("RETURNS-ADDED", `${path}.returns`, `the operation now returns ${describe(after)}`, { typescript: "minor", python: "minor", java: "major", go: "major", rust: "major", csharp: "major" });
    else if (before !== undefined && after === undefined) this.add("RETURNS-REMOVED", `${path}.returns`, "the operation no longer returns a value", all("major"));
    else if (before !== undefined && after !== undefined) {
      this.typeChanged("RETURNS-CHANGED", `${path}.returns`, before, after, false, true, (old, now) => `the operation returns ${describe(now)} instead of ${describe(old)}`);
    }
  }

  /**
   * Two types in the same position, when they differ. What callers send is a request position and what they read a
   * response position. A list's items, a map's values and an inline object's fields are compared where they are, so
   * an enum value that appears inside a list is reported as an enum change, not as a different type.
   */
  private typeChanged(rule: string, at: string, before: TypeNode, after: TypeNode, request: boolean, response: boolean, describeChange: (before: TypeNode, after: TypeNode) => string): void {
    if (same(before, after)) return;
    if (before.kind === "list" && after.kind === "list") return this.typeChanged(rule, `${at}[]`, before.item, after.item, request, response, describeChange);
    if (before.kind === "map" && after.kind === "map") return this.typeChanged(rule, `${at}{}`, before.value, after.value, request, response, describeChange);
    if (before.kind === "enum" && after.kind === "enum") {
      const removed = before.values.filter((value) => !after.values.includes(value));
      const added = after.values.filter((value) => !before.values.includes(value));
      if (removed.length > 0) this.add("ENUM-VALUE-REMOVED", at, `${removed.join(", ")} can no longer be used for ${at}`, all(request ? "major" : "minor"));
      if (added.length > 0) this.add("ENUM-VALUE-ADDED", at, `${added.join(", ")} added to ${at}`, all("minor"));
      return;
    }
    if (before.kind === "object" && after.kind === "object") {
      const count = this.changes.length;
      this.fields(at, before.fields, after.fields, request, response, "field");
      if (this.changes.length > count) return;
    }
    this.add(rule, at, describeChange(before, after), all("major"));
  }
}

function describePagination(paginate: Pagination): string {
  if (paginate.kind === "cursor") return `cursor ${paginate.next} → ${paginate.in === "body" ? `body field ${paginate.param}` : paginate.param} (items ${paginate.items})`;
  if (paginate.kind === "after") return `last item's ${paginate.id} after ${paginate.more} → ${paginate.param} (items ${paginate.items})`;
  if (paginate.kind === "offset") return `offset ${paginate.param} (items ${paginate.items})`;
  return `Link header (items ${paginate.items ?? "the result"})`;
}

/** Documentation is not part of the API: editing a doc string is never a change. */
function withoutDocs<T>(value: T): T {
  if (Array.isArray(value)) return value.map(withoutDocs) as T;
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).filter(([key]) => key !== "doc").map(([key, item]) => [key, withoutDocs(item)])) as T;
  }
  return value;
}

/** Every change between two API surfaces (an IR or its api.json), in a stable order. */
export function diffApi(before: Ir, after: Ir): Change[] {
  return new Differ(withoutDocs(before), withoutDocs(after)).run();
}
