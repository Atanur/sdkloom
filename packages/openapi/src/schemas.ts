// OpenAPI schemas (3.0 and 3.1) as sdkloom type expressions: t.* calls, models and unions, declared before use.
//
// Every expression this file returns is one the IR accepts in the place it is used: nullable only where sdkloom allows it
// (a model field, an operation result); a oneOf as a model field, an operation body or result or the items of a list or
// map there (not as an event or an error body); bytes only where JSON can hold them; enums with at least one distinct
// non-empty string. A schema that refers back to itself becomes a t.lazy() reference to its constant (which then has an
// explicit type, since TypeScript cannot infer a type that contains itself); only a cycle no finite value can satisfy
// (required, non-null properties all the way round) is cut with a map of strings and a warning.

import type { Diagnostics } from "./diagnostics.ts";
import { infiniteComponents } from "./finite.ts";
import { isRecord, mergeAllOf, SCHEMA_REF, withoutNull, type Json, type Schema } from "./json.ts";
import { key, pascal, str, unique } from "./names.ts";

export { isRecord, type Json, type Schema };

/** Schema keywords that have no sdkloom type; a schema using one is imported without it. */
const IGNORED_KEYWORDS = ["not", "patternProperties", "if", "const"] as const;

/**
 * Where a type is used: inside a model (bytes and oneOf are fine there), as a whole body or result (a binary string is
 * the raw bytes), as the items of a list or map that is a whole body or result, as the body of an error, or as the data
 * of an event (neither can be a oneOf or bytes).
 */
export type Place = "field" | "body" | "list-body" | "error" | "event";

/** Whether a oneOf may be used in this place. */
const oneOfAllowed = (place: Place): boolean => place === "field" || place === "body" || place === "list-body";

/** The place of the items of a list or the values of a map. */
const nestedPlace = (place: Place): Place => (place === "field" ? "field" : place === "error" || place === "event" ? "event" : "list-body");

/**
 * Which way a schema travels. readOnly properties exist only in responses and writeOnly ones only in requests, so a model
 * that has either (directly or through the models it uses) is declared once per direction.
 */
export type Direction = "request" | "response";

/** "keep": the type may be null (a model field, an operation result); "drop": it may not, and a null is reported. */
export type Nulls = "keep" | "drop";

/**
 * Scalars are narrower in some places: a parameter cannot be bytes, and a form field or a response header can only be a
 * string, number, boolean, datetime or enum (no date, uuid or bytes).
 */
export type Scalars = "param" | "form";

export interface TypeOptions {
  readonly place?: Place;
  readonly nulls?: Nulls;
  readonly direction?: Direction;
  readonly scalars?: Scalars;
  /** The type is the type of a required, non-null model property: a cycle closed through it needs a way out. */
  readonly mandatory?: boolean;
}

interface Typed {
  readonly code: string;
  readonly nullable: boolean;
}

/** What a parameter's schema is to the SDK: one value, a list of values, or something a query string or path cannot carry. */
export type ParameterKind = "scalar" | "list" | "other";

/** The first non-null JSON type a schema names, or undefined. */
function typeName(schema: Schema): string | undefined {
  const type = schema["type"];
  if (typeof type === "string") return type;
  if (!Array.isArray(type)) return undefined;
  const real = type.filter((entry) => entry !== "null");
  return typeof real[0] === "string" ? real[0] : undefined;
}

const SCALAR_TYPES: ReadonlySet<string> = new Set(["string", "integer", "number", "boolean"]);

/** Every `$ref` to a component schema anywhere inside a value. */
function refsIn(value: Json | undefined, found: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) value.forEach((entry) => refsIn(entry, found));
  else if (isRecord(value)) {
    const ref = value["$ref"];
    if (typeof ref === "string" && ref.startsWith(SCHEMA_REF)) found.add(ref.slice(SCHEMA_REF.length));
    Object.values(value).forEach((entry) => refsIn(entry, found));
  }
  return found;
}

/** Whether a schema (or the component it refers to, or its single allOf part) carries the flag, e.g. readOnly. */
function flagged(components: Readonly<Record<string, Json>>, schema: Json | undefined, flag: "readOnly" | "writeOnly", depth = 0): boolean {
  if (!isRecord(schema) || depth > 8) return false;
  if (schema[flag] === true) return true;
  const ref = schema["$ref"];
  if (typeof ref === "string") return ref.startsWith(SCHEMA_REF) && flagged(components, components[ref.slice(SCHEMA_REF.length)], flag, depth + 1);
  const parts = schema["allOf"];
  return Array.isArray(parts) && parts.length === 1 && flagged(components, parts[0], flag, depth + 1);
}

/** Whether a schema (not following refs) has a readOnly or writeOnly property anywhere inside it. */
function hasDirectional(components: Readonly<Record<string, Json>>, schema: Json | undefined): boolean {
  if (Array.isArray(schema)) return schema.some((entry) => hasDirectional(components, entry));
  if (!isRecord(schema)) return false;
  const properties = schema["properties"];
  if (isRecord(properties) && Object.values(properties).some((property) => flagged(components, property, "readOnly") || flagged(components, property, "writeOnly"))) return true;
  return Object.values(schema).some((value) => hasDirectional(components, value));
}

/** The component schemas that have readOnly or writeOnly properties, or use a schema that does. */
function directionalComponents(components: Readonly<Record<string, Json>>): ReadonlySet<string> {
  const split = new Set(Object.keys(components).filter((name) => hasDirectional(components, components[name])));
  const uses = new Map(Object.entries(components).map(([name, schema]) => [name, [...refsIn(schema)]] as const));
  for (let changed = true; changed; ) {
    changed = false;
    for (const [name, used] of uses) {
      if (!split.has(name) && used.some((other) => split.has(other))) {
        split.add(name);
        changed = true;
      }
    }
  }
  return split;
}

/** What a component schema becomes: a model, a discriminated union or a oneOf. */
type ComponentKind = "model" | "union" | "oneOf";

/** What a oneOf option is in JSON, and (for a model or a union) the JSON names of its required fields. */
interface VariantInfo {
  readonly kind: string;
  readonly required?: readonly string[];
}

/** A union whose declaration waits until the models it needs have been declared. */
interface Deferred {
  readonly name: string;
  readonly schema: Schema;
  readonly hint: string;
  readonly constant: string;
  readonly marker: string;
  readonly blockers: readonly string[];
}

/**
 * Turns schemas into sdkloom code. Component schemas that are objects, unions or oneOfs become named constants, emitted
 * in dependency order. A reference to a constant that is not declared yet (a cycle) is `t.lazy(() => Name)`.
 */
export class Schemas {
  /** Declarations in the order they must appear. */
  readonly declarations: string[] = [];
  readonly #diagnostics: Diagnostics;
  /** The names an overlay gives component schemas (by their name in the document). */
  readonly #modelNames: ReadonlyMap<string, string>;
  readonly #components: Readonly<Record<string, Json>>;
  /** Component schemas declared once per direction, see Direction. */
  readonly #directional: ReadonlySet<string>;
  /** Component schemas no finite value can have; a cycle must not be closed through one of their required properties. */
  readonly #infinite: ReadonlySet<string>;
  #direction: Direction = "response";
  #scalars: Scalars | undefined;
  /** Marker → constant: every component that has a name, declared or still waiting to be. */
  readonly #declared = new Map<string, string>();
  /** The constants whose declaration has been written. */
  readonly #emitted = new Set<string>();
  /** The constants declared as models (a union's variants must be one). */
  readonly #models = new Set<string>();
  /** Marker → what it is, for the declarations being written (a stack, innermost last). */
  readonly #inProgress = new Map<string, ComponentKind>();
  readonly #deferred = new Map<string, Deferred>();
  readonly #kinds = new Map<string, ComponentKind>();
  /** Constants some t.lazy() refers to: they get an explicit type, or TypeScript cannot infer the cycle. */
  readonly #lazyTargets = new Set<string>();
  /** Which of ModelType and Type the declarations written need to import. */
  readonly #typeImports = new Set<"ModelType" | "Type">();
  readonly #inlining = new Set<string>();
  readonly #taken = new Set<string>(["model", "union", "t", "sdk", "get", "post", "put", "patch", "del", "page", "ModelType", "Type"]);
  /** Component schemas used as variants of a discriminated union: their models leave the discriminator out. */
  readonly #variantTags = new Map<string, string>();
  /** How many integer schemas declare format int64: they are imported as t.int(), see `summary`. */
  #int64Schemas = 0;

  constructor(components: Readonly<Record<string, Json>>, diagnostics: Diagnostics, modelNames: ReadonlyMap<string, string> = new Map()) {
    this.#components = components;
    this.#diagnostics = diagnostics;
    this.#modelNames = modelNames;
    this.#directional = directionalComponents(components);
    this.#infinite = infiniteComponents(components);
    for (const schema of Object.values(components)) {
      if (!isRecord(schema)) continue;
      const discriminator = schema["discriminator"];
      const variants = schema["oneOf"] ?? schema["anyOf"];
      if (!isRecord(discriminator) || typeof discriminator["propertyName"] !== "string" || !Array.isArray(variants)) continue;
      for (const variant of variants) {
        const ref = isRecord(variant) ? variant["$ref"] : undefined;
        if (typeof ref === "string" && ref.startsWith(SCHEMA_REF)) this.#variantTags.set(ref.slice(SCHEMA_REF.length), discriminator["propertyName"]);
      }
    }
  }

  #warn(code: Parameters<Diagnostics["add"]>[0], location: string, message: string, fragment?: Json): void {
    this.#diagnostics.add(code, location, message, fragment);
  }

  /** Warnings about the document as a whole, known once every schema has been read. */
  get summary(): string[] {
    return this.#int64Schemas === 0
      ? []
      : [
          `${this.#int64Schemas} integer schema${this.#int64Schemas === 1 ? "" : "s"} with format int64 imported as t.int(): the TypeScript SDK refuses a value beyond 2^53 for it; change ids and counters that can be that large to t.int64() (a bigint in TypeScript, a 64-bit integer in every other language)`,
        ];
  }

  /** The type names the declarations written use and the definition must import from @sdkloom/core. */
  get typeImports(): readonly string[] {
    return [...this.#typeImports].sort();
  }

  /** The `{ doc: … }` options of a schema with a description, as code ("" without one). */
  #doc(schema: Schema): string {
    const text = typeof schema["description"] === "string" ? schema["description"] : typeof schema["title"] === "string" ? schema["title"] : undefined;
    return text === undefined || text.trim() === "" ? "" : `{ doc: ${str(text.trim())} }`;
  }

  /**
   * The code of a type: `t.string()`, `t.list(Pet)`, a model constant, … `hint` names inline models. A nullable type is
   * wrapped in t.nullable when `nulls` is "keep" (the default); otherwise it is read as non-null and the null is reported.
   */
  type(input: Json | undefined, hint: string, options: TypeOptions = {}): string {
    const previous = { direction: this.#direction, scalars: this.#scalars };
    if (options.direction !== undefined) this.#direction = options.direction;
    if (options.scalars !== undefined) this.#scalars = options.scalars;
    const place = options.place ?? "field";
    try {
      const { code, nullable } = this.#typed(input, hint, place, options.mandatory ?? false);
      if (!nullable) return code;
      const keep = (options.nulls ?? "keep") === "keep";
      // A whole bytes body cannot be null, and the IR refuses a nullable bytes result.
      if (keep && !(place === "body" && code.startsWith("t.bytes("))) return `t.nullable(${code})`;
      // Unknown already holds a null; there is nothing to drop.
      if (code.startsWith("t.unknown(")) return code;
      this.#warn("nullable-dropped", hint, `${hint}: null is not supported here (list items, map values, request bodies, parameters, events and error bodies cannot be null); read as ${code}`);
      return code;
    } finally {
      this.#direction = previous.direction;
      this.#scalars = previous.scalars;
    }
  }

  /** A type nested in a list, a map or a union: never null. */
  #nested(input: Json | undefined, hint: string, place: Place): string {
    return this.type(input, hint, { place, nulls: "drop" });
  }

  #typed(input: Json | undefined, hint: string, place: Place, mandatory: boolean): Typed {
    if (!isRecord(input)) {
      // `true` (3.1) and a missing schema both allow any JSON value.
      if (typeof input !== "boolean") this.#warn("schema-missing", hint, `${hint}: no schema; used t.unknown() (any JSON value)`);
      return { code: "t.unknown()", nullable: false };
    }
    const { schema, nullable } = withoutNull(input);
    for (const keyword of IGNORED_KEYWORDS) {
      if (schema[keyword] !== undefined) this.#warn("schema-keyword-ignored", hint, `${hint}: ${keyword} is not supported; left out`, { [keyword]: schema[keyword] });
    }
    const inner = this.#nonNull(schema, hint, place, mandatory);
    return { code: inner.code, nullable: nullable || inner.nullable };
  }

  #plain(code: string): Typed {
    return { code, nullable: false };
  }

  /** The members of an enum that the IR accepts: distinct, non-empty strings; what was left out is reported. */
  #enumValues(schema: Schema, hint: string): readonly string[] {
    const members = Array.isArray(schema["enum"]) ? schema["enum"] : [];
    const values = new Set<string>();
    let empty = 0;
    let repeated = 0;
    let other = 0;
    for (const member of members) {
      // null is how a 3.0 enum says "or null"; it is the schema's nullable, not a value.
      if (member === null) continue;
      if (typeof member !== "string") other += 1;
      else if (member === "") empty += 1;
      else if (values.has(member)) repeated += 1;
      else values.add(member);
    }
    if (other > 0) this.#warn("enum-non-string", hint, `${hint}: only string enums are supported; ${other} non-string value${other === 1 ? "" : "s"} left out`, schema);
    if (empty + repeated > 0) {
      const parts = [...(empty === 0 ? [] : [`${empty} empty value${empty === 1 ? "" : "s"}`]), ...(repeated === 0 ? [] : [`${repeated} repeated value${repeated === 1 ? "" : "s"}`])];
      this.#warn("enum-value-dropped", hint, `${hint}: ${parts.join(" and ")} left out of the enum (decoding keeps a value the enum does not list, so the SDK still reads it)`, schema);
    }
    return [...values];
  }

  /** A string schema: `format` picks datetime, date, uuid or bytes where the place and the scalars allow them. */
  #string(schema: Schema, hint: string, place: Place, doc: string): string {
    const format = schema["format"];
    const wholeBody = place === "body" || place === "error";
    if (format === "date-time") return `t.datetime(${doc})`;
    if (this.#scalars !== "form") {
      if (format === "date") return `t.date(${doc})`;
      if (format === "uuid") return `t.uuid(${doc})`;
    }
    // Base64 inside JSON is bytes; as a whole body or result, a parameter or a form field it stays a string.
    if (format === "byte" && this.#scalars === undefined && place !== "body" && place !== "error" && place !== "event") return `t.bytes(${doc})`;
    if (format === "binary") {
      if (wholeBody && this.#scalars === undefined) return `t.bytes(${doc})`;
      this.#warn("binary-in-model", hint, `${hint}: binary data inside a model is not supported; used a string (send files as multipart)`, schema);
    }
    return `t.string(${doc})`;
  }

  #nonNull(schema: Schema, hint: string, place: Place, mandatory: boolean): Typed {
    const ref = schema["$ref"];
    if (typeof ref === "string") return this.#ref(ref, hint, place, mandatory);
    const doc = this.#doc(schema);
    if (Array.isArray(schema["allOf"])) {
      const single = this.#singlePart(schema);
      if (single !== undefined) return this.#typed(single, hint, place, mandatory);
      // allOf of a single nullable component is that component and stays nullable.
      const only = schema["allOf"].length === 1 ? schema["allOf"][0] : undefined;
      const inherited = isRecord(only) && typeof only["$ref"] === "string" && this.#nullableRef(only["$ref"]);
      return { code: this.#declareInline(hint, (constant) => this.#model(constant, this.#merge(schema), doc)), nullable: inherited };
    }
    if (Array.isArray(schema["oneOf"]) || Array.isArray(schema["anyOf"])) return this.#union(schema, hint, place);
    if (Array.isArray(schema["enum"])) {
      const values = this.#enumValues(schema, hint);
      if (values.length === 0) return this.#nonNull({ ...schema, enum: null }, hint, place, mandatory);
      return this.#plain(`t.enum([${values.map(str).join(", ")}]${doc === "" ? "" : `, ${doc}`})`);
    }
    if (Array.isArray(schema["type"]) && schema["type"].length > 1) {
      this.#warn("multiple-types", hint, `${hint}: a schema of the types ${schema["type"].map(String).join(", ")} was read as ${String(schema["type"][0])}`, schema);
    }
    const type = Array.isArray(schema["type"]) ? schema["type"][0] : schema["type"];
    switch (type) {
      case "string":
        return this.#plain(this.#string(schema, hint, place, doc));
      case "integer":
        if (schema["format"] === "int64") this.#int64Schemas += 1;
        return this.#plain(`t.int(${doc})`);
      case "number":
        return this.#plain(`t.number(${doc})`);
      case "boolean":
        return this.#plain(`t.bool(${doc})`);
      case "array":
        return this.#plain(`t.list(${this.#nested(schema["items"] ?? undefined, `${hint}Item`, nestedPlace(place))}${doc === "" ? "" : `, ${doc}`})`);
      case "object":
      case undefined: {
        const properties = schema["properties"];
        if (isRecord(properties) && Object.keys(properties).length > 0) return this.#plain(this.#declareInline(hint, (constant) => this.#model(constant, schema, doc)));
        const extra = schema["additionalProperties"];
        const suffix = doc === "" ? "" : `, ${doc}`;
        if (isRecord(extra)) return this.#plain(`t.map(${this.#nested(extra, `${hint}Value`, nestedPlace(place))}${suffix})`);
        // No type and nothing said about properties: any JSON value. A free-form object is a map of any JSON value.
        if (type === undefined && extra === undefined) return this.#plain(`t.unknown(${doc})`);
        return this.#plain(`t.map(t.unknown()${suffix})`);
      }
      default:
        this.#warn("unsupported-type", hint, `${hint}: unsupported type ${JSON.stringify(type)}; used a string`, schema);
        return this.#plain(`t.string(${doc})`);
    }
  }

  /** Whether the component schema a $ref names is nullable. */
  #nullableRef(ref: string): boolean {
    const target = ref.startsWith(SCHEMA_REF) ? this.#components[ref.slice(SCHEMA_REF.length)] : undefined;
    return isRecord(target) && withoutNull(target).nullable;
  }

  /** The key a component is declared under: one per direction when it has readOnly or writeOnly properties, one for forms. */
  #key(name: string): string {
    return `${name}${this.#directional.has(name) ? `\u0000${this.#direction}` : ""}${this.#scalars === "form" ? "\u0000form" : ""}`;
  }

  /** What a component schema is declared as, or undefined when it is inlined (a list, a map, an enum, a plain type…). */
  #componentKind(schema: Schema, place: Place): ComponentKind | undefined {
    const options = schema["oneOf"] ?? schema["anyOf"];
    const discriminator = schema["discriminator"];
    if (Array.isArray(options) && isRecord(discriminator) && typeof discriminator["propertyName"] === "string") return "union";
    if (isRecord(schema["properties"])) return "model";
    if (Array.isArray(schema["allOf"]) && Object.keys(this.#merge(schema)["properties"] as Schema).length > 0) return "model";
    if (Array.isArray(options) && oneOfAllowed(place) && this.#oneOfPlan(options) !== undefined) return "oneOf";
    return undefined;
  }

  /** A $ref: a component that is an object, a union or a oneOf becomes its constant, anything else is inlined. */
  #ref(ref: string, hint: string, place: Place, mandatory: boolean): Typed {
    if (!ref.startsWith(SCHEMA_REF)) {
      this.#warn("ref-external", hint, `${hint}: ${ref} is not a component schema; used a map of strings`, { $ref: ref });
      return this.#plain("t.map(t.string())");
    }
    const name = ref.slice(SCHEMA_REF.length);
    const target = this.#components[name];
    if (!isRecord(target)) {
      this.#warn("ref-missing", hint, `${hint}: ${ref} does not exist; used a map of strings`, { $ref: ref });
      return this.#plain("t.map(t.string())");
    }
    const { schema, nullable } = withoutNull(target);
    const kind = this.#componentKind(schema, place);
    if (kind === undefined) {
      // Inlined (a list, a map, an enum…): a schema that contains itself cannot be inlined.
      const marker = this.#key(name);
      if (this.#inlining.has(marker)) {
        this.#warn("recursive-schema", hint, `${hint}: ${name} is a list, map or other plain schema that contains itself, which has no name to refer back to; this reference is a map of strings`, { $ref: `${SCHEMA_REF}${name}` });
        return this.#plain("t.map(t.string())");
      }
      this.#inlining.add(marker);
      const typed = this.#typed(target, pascal(name), place, mandatory);
      this.#inlining.delete(marker);
      return typed;
    }
    return { code: this.#declareComponent(name, schema, hint, kind, mandatory), nullable };
  }

  /** `t.lazy(() => Name)` for a constant that is not written yet; the constant itself once it is. */
  #reference(constant: string): string {
    if (this.#emitted.has(constant)) return constant;
    this.#lazyTargets.add(constant);
    return `t.lazy(() => ${constant})`;
  }

  /** Why a reference back to a declaration being written cannot be a t.lazy(), or undefined when it can. */
  #cannotRecurse(marker: string, name: string, kind: ComponentKind, mandatory: boolean): string | undefined {
    if (mandatory && this.#infinite.has(name)) return `${name} needs a value of itself through required, non-null properties all the way round, so no finite value exists`;
    if (kind !== "oneOf") return undefined;
    // A oneOf that contains itself with no model between (a list of itself) cannot be read by the definition.
    const above = [...this.#inProgress].slice([...this.#inProgress.keys()].indexOf(marker) + 1);
    return above.every(([, inner]) => inner === "oneOf") ? `${name} is a oneOf that contains itself with no model in between` : undefined;
  }

  #declareComponent(name: string, schema: Schema, hint: string, kind: ComponentKind, mandatory: boolean): string {
    const marker = this.#key(name);
    const reserved = this.#declared.get(marker);
    if (reserved !== undefined) {
      if (this.#inProgress.has(marker)) {
        const reason = this.#cannotRecurse(marker, name, kind, mandatory);
        if (reason !== undefined) {
          this.#warn("recursive-schema", hint, `${hint}: ${reason}; this reference is a map of strings`, { $ref: `${SCHEMA_REF}${name}` });
          return "t.map(t.string())";
        }
      }
      return this.#reference(reserved);
    }
    const suffix = this.#directional.has(name) && this.#direction === "request" ? "Input" : "";
    const constant = unique(`${pascal(this.#modelNames.get(name) ?? name)}${suffix}`, this.#taken);
    this.#declared.set(marker, constant);
    this.#kinds.set(constant, kind);
    // A union holds its variants themselves, so they must exist first: it waits for the models being written now.
    const blockers = kind === "union" ? this.#variantMarkers(schema).filter((variant) => this.#inProgress.has(variant)) : [];
    if (blockers.length > 0) {
      this.#deferred.set(marker, { name, schema, hint, constant, marker, blockers });
      return this.#reference(constant);
    }
    this.#emit(name, schema, constant, marker, kind);
    this.#flush();
    return constant;
  }

  /** The markers of the component schemas a union lists as variants. */
  #variantMarkers(schema: Schema): readonly string[] {
    return ((schema["oneOf"] ?? schema["anyOf"]) as readonly Json[]).flatMap((variant) => {
      const ref = isRecord(variant) ? variant["$ref"] : undefined;
      return typeof ref === "string" && ref.startsWith(SCHEMA_REF) ? [this.#key(ref.slice(SCHEMA_REF.length))] : [];
    });
  }

  /** Writes the unions that were waiting for models which are written now. */
  #flush(): void {
    for (;;) {
      const ready = [...this.#deferred.values()].find((entry) => entry.blockers.every((blocker) => !this.#inProgress.has(blocker)));
      if (ready === undefined) return;
      this.#deferred.delete(ready.marker);
      this.#emit(ready.name, ready.schema, ready.constant, ready.marker, "union");
    }
  }

  #emit(name: string, schema: Schema, constant: string, marker: string, kind: ComponentKind): void {
    this.#inProgress.set(marker, kind);
    const doc = this.#doc(schema);
    let code: string;
    if (kind === "union") code = this.#unionDeclaration(constant, schema, doc);
    else if (kind === "oneOf") code = this.#oneOfDeclaration(constant, schema, doc);
    else {
      if (Array.isArray(schema["oneOf"]) || Array.isArray(schema["anyOf"])) {
        this.#warn("union-approximated", name, `${name}: oneOf/anyOf without a discriminator next to properties; used the schema's properties and left the union out`, schema);
      }
      code = this.#model(constant, Array.isArray(schema["allOf"]) ? this.#merge(schema) : schema, doc, this.#variantTags.get(name));
    }
    this.#push(constant, code);
    this.#inProgress.delete(marker);
  }

  /** Writes `const Name = code;`, with an explicit type when a t.lazy() refers to it. */
  #push(constant: string, code: string): void {
    const model = code.startsWith("model(");
    const annotation = this.#lazyTargets.has(constant) ? (model ? "ModelType" : "Type") : undefined;
    if (annotation !== undefined) this.#typeImports.add(annotation);
    this.declarations.push(`const ${constant}${annotation === undefined ? "" : `: ${annotation}<unknown>`} = ${code};`);
    if (model) this.#models.add(constant);
    this.#emitted.add(constant);
  }

  #declareInline(hint: string, build: (constant: string) => string): string {
    const constant = unique(pascal(hint), this.#taken);
    const marker = `\u0001inline:${constant}`;
    // An anonymous model breaks a cycle like a named one.
    this.#inProgress.set(marker, "model");
    const code = build(constant);
    this.#inProgress.delete(marker);
    this.#push(constant, code);
    return constant;
  }

  /** An allOf whose parts declare no properties (one $ref to an enum, say) is that part, not an empty model. */
  #singlePart(schema: Schema): Json | undefined {
    const parts = schema["allOf"];
    if (!Array.isArray(parts) || Object.keys(this.#merge(schema)["properties"] as Schema).length > 0) return undefined;
    if (parts.length !== 1) this.#warn("allof-first-part", "allOf", "an allOf without properties in any part is read as its first part", schema);
    const first = parts[0];
    return isRecord(first) ? { ...first, ...(schema["description"] === undefined ? {} : { description: schema["description"] }) } : undefined;
  }

  #merge(schema: Schema): Schema {
    return mergeAllOf(this.#components, schema);
  }

  /** A property left out of the model of this direction: readOnly ones are not sent, writeOnly ones never come back. */
  #leftOut(property: Json): boolean {
    return flagged(this.#components, property, this.#direction === "request" ? "readOnly" : "writeOnly");
  }

  /** Whether a property's schema allows null (its own, or the component it refers to). */
  #allowsNull(property: Json): boolean {
    if (!isRecord(property)) return true;
    const ref = property["$ref"];
    return withoutNull(property).nullable || (typeof ref === "string" && this.#nullableRef(ref));
  }

  /** `model("Name", { … })`: required properties as they are, the others optional. */
  #model(constant: string, schema: Schema, doc: string, without?: string): string {
    const properties = isRecord(schema["properties"]) ? schema["properties"] : {};
    const required = new Set(Array.isArray(schema["required"]) ? schema["required"].filter((entry): entry is string => typeof entry === "string") : []);
    const fields = Object.entries(properties)
      .filter(([name, property]) => name !== without && !this.#leftOut(property))
      .map(([name, property]) => {
        const mandatory = required.has(name) && !this.#allowsNull(property);
        const inner = this.type(property, `${constant}${pascal(name)}`, { mandatory });
        // Any JSON value includes null; a field would refuse it unless it says so.
        const type = inner.startsWith("t.unknown(") ? `t.nullable(${inner})` : inner;
        return `${key(name)}: ${required.has(name) ? type : `t.optional(${type})`}`;
      });
    return `model(${str(constant)}, { ${fields.join(", ")} }${doc === "" ? "" : `, ${doc}`})`;
  }

  /** oneOf/anyOf without a discriminator becomes t.oneOf when the IR can tell the options apart; anything else falls back with a warning. */
  #union(schema: Schema, hint: string, place: Place): Typed {
    const discriminator = schema["discriminator"];
    if (isRecord(discriminator) && typeof discriminator["propertyName"] === "string") {
      return this.#plain(this.#declareInline(hint, (constant) => this.#unionDeclaration(constant, schema, this.#doc(schema))));
    }
    const options = (schema["oneOf"] ?? schema["anyOf"]) as readonly Json[];
    const plan = oneOfAllowed(place) ? this.#oneOfPlan(options) : undefined;
    if (plan !== undefined) return this.#plain(`t.oneOf(${plan.map((option, index) => this.#nested(option, `${hint}Option${index + 1}`, "field")).join(", ")})`);
    this.#warn(
      "union-approximated",
      hint,
      `${hint}: oneOf/anyOf without a discriminator is only supported in a model field, an operation body or result (not an event or an error body), and for options of different JSON kinds or models told apart by their required fields; used its first option`,
      schema,
    );
    return this.#typed(options[0] ?? null, hint, place, false);
  }

  /** A oneOf component: `t.oneOf(A, B, { name })` over the options in the order the IR can read them. */
  #oneOfDeclaration(constant: string, schema: Schema, doc: string): string {
    const plan = this.#oneOfPlan((schema["oneOf"] ?? schema["anyOf"]) as readonly Json[]) ?? [];
    const variants = plan.map((option, index) => this.#nested(option, `${constant}Option${index + 1}`, "field"));
    return `t.oneOf(${variants.join(", ")}, { name: ${str(constant)}${doc === "" ? "" : `, ${doc.slice(2, -2).trim()}`} })`;
  }

  /**
   * The options of a oneOf in the order t.oneOf takes them, or undefined when the IR cannot tell them apart: there are at
   * least two, each has a JSON kind, the kinds other than object differ, and several objects are all models or unions
   * (maps would match any object) whose required fields no earlier one is a subset of. Objects with more required
   * fields come first, otherwise in the order given.
   */
  #oneOfPlan(options: readonly Json[]): readonly Json[] | undefined {
    const infos = options.map((option) => this.#variantInfo(option, 0));
    if (options.length < 2 || infos.some((info) => info === undefined)) return undefined;
    const known = infos as readonly VariantInfo[];
    const kinds = known.filter((info) => info.kind !== "object").map((info) => info.kind);
    if (new Set(kinds).size !== kinds.length) return undefined;
    const slots = known.flatMap((info, index) => (info.kind === "object" ? [index] : []));
    if (slots.length < 2) return options;
    if (slots.some((slot) => known[slot]?.required === undefined)) return undefined;
    const required = (slot: number): ReadonlySet<string> => new Set(known[slot]?.required);
    const sorted = [...slots].sort((a, b) => required(b).size - required(a).size);
    for (const [position, slot] of sorted.entries()) {
      const names = required(slot);
      if (sorted.slice(position + 1).some((later) => [...names].every((name) => required(later).has(name)))) return undefined;
    }
    const placed = new Map(slots.map((slot, position) => [slot, sorted[position] as number] as const));
    return options.map((option, index) => options[placed.get(index) ?? index] ?? option);
  }

  /** The names of the required properties of a model schema (those its model has, in this direction). */
  #requiredNames(schema: Schema, componentName?: string): readonly string[] {
    const properties = isRecord(schema["properties"]) ? schema["properties"] : {};
    const required = Array.isArray(schema["required"]) ? schema["required"] : [];
    const without = componentName === undefined ? undefined : this.#variantTags.get(componentName);
    return Object.entries(properties)
      .filter(([name, property]) => name !== without && !this.#leftOut(property) && required.includes(name))
      .map(([name]) => name);
  }

  /** What a oneOf option is in JSON, or undefined when it cannot be one option (nullable, bytes, unknown, another oneOf). */
  #variantInfo(schema: Json, depth: number, componentName?: string): VariantInfo | undefined {
    if (!isRecord(schema) || depth > 8) return undefined;
    const ref = schema["$ref"];
    if (typeof ref === "string") {
      if (!ref.startsWith(SCHEMA_REF)) return undefined;
      const name = ref.slice(SCHEMA_REF.length);
      return this.#variantInfo(this.#components[name] ?? null, depth + 1, name);
    }
    const { schema: plain, nullable } = withoutNull(schema);
    // Nullable variants cannot be told apart from an absent one; they are not variants of a oneOf.
    if (nullable) return undefined;
    const options = plain["oneOf"] ?? plain["anyOf"];
    const discriminator = plain["discriminator"];
    if (isRecord(discriminator)) return Array.isArray(options) ? { kind: "object", ...(typeof discriminator["propertyName"] === "string" ? { required: [discriminator["propertyName"]] } : {}) } : undefined;
    if (Array.isArray(options)) return undefined;
    if (Array.isArray(plain["allOf"])) {
      const merged = this.#merge(plain);
      if (Object.keys(merged["properties"] as Schema).length > 0) return { kind: "object", required: this.#requiredNames(merged, componentName) };
      return this.#variantInfo(plain["allOf"][0] ?? null, depth + 1);
    }
    if (Array.isArray(plain["enum"])) return plain["enum"].every((value) => typeof value === "string") ? { kind: "string" } : undefined;
    const type = Array.isArray(plain["type"]) ? (plain["type"].length === 1 ? plain["type"][0] : undefined) : plain["type"];
    if (type === "string") return plain["format"] === "binary" || plain["format"] === "byte" ? undefined : { kind: "string" };
    if (type === "integer" || type === "number") return { kind: "number" };
    if (type === "boolean") return { kind: "boolean" };
    if (type === "array") return { kind: "array" };
    if (type === "object" || type === undefined) {
      if (isRecord(plain["properties"]) && Object.keys(plain["properties"]).length > 0) return { kind: "object", required: this.#requiredNames(plain, componentName) };
      return isRecord(plain["additionalProperties"]) ? { kind: "object" } : undefined;
    }
    return undefined;
  }

  #unionDeclaration(constant: string, schema: Schema, doc: string): string {
    const discriminator = schema["discriminator"];
    if (!isRecord(discriminator) || typeof discriminator["propertyName"] !== "string") {
      this.#warn("union-approximated", constant, `${constant}: oneOf/anyOf without a propertyName; used the schema's properties and left the union out`, schema);
      return this.#model(constant, schema, doc);
    }
    const property = discriminator["propertyName"];
    const mapping = isRecord(discriminator["mapping"]) ? discriminator["mapping"] : {};
    // Mapping values are refs or bare schema names ("dog": "Dog"); the first tag for a schema wins.
    const tagOf = new Map<string, string>();
    for (const [tag, ref] of Object.entries(mapping)) {
      const full = String(ref).startsWith("#/") ? String(ref) : `${SCHEMA_REF}${String(ref)}`;
      if (!tagOf.has(full)) tagOf.set(full, tag);
    }
    const variants: string[] = [];
    for (const variant of (schema["oneOf"] ?? schema["anyOf"]) as readonly Json[]) {
      const ref = isRecord(variant) ? variant["$ref"] : undefined;
      if (typeof ref !== "string" || !ref.startsWith(SCHEMA_REF)) {
        this.#warn("union-variant-not-ref", constant, `${constant}: a union variant must be a component schema ($ref); left one out`, variant);
        continue;
      }
      const name = ref.slice(SCHEMA_REF.length);
      this.#variantTags.set(name, property);
      const code = this.#ref(ref, constant, "field", false).code;
      // A variant is a model: a reference that became a map or a t.lazy() (a model still being written), a union or a plain type is not one.
      if (!this.#models.has(code)) {
        this.#warn("union-variant-not-ref", constant, `${constant}: variant ${name} is not an object model (a recursive reference, a union or a plain type); left one out`, variant);
        continue;
      }
      variants.push(`${key(tagOf.get(ref) ?? name)}: ${code}`);
    }
    if (variants.length === 0) {
      this.#warn("union-approximated", constant, `${constant}: no variant of the union is an object model; used the schema's properties and left the union out`, schema);
      return this.#model(constant, schema, doc);
    }
    return `union(${str(constant)}, ${str(property)}, { ${variants.join(", ")} }${doc === "" ? "" : `, ${doc}`})`;
  }

  /** What a parameter's schema is to the SDK: one value, a list of values, or something that is neither. */
  parameterKind(schema: Json | undefined, depth = 0): ParameterKind {
    if (!isRecord(schema) || depth > 8) return "other";
    const ref = schema["$ref"];
    if (typeof ref === "string") return ref.startsWith(SCHEMA_REF) ? this.parameterKind(this.#components[ref.slice(SCHEMA_REF.length)], depth + 1) : "other";
    const { schema: plain } = withoutNull(schema);
    if (Array.isArray(plain["oneOf"]) || Array.isArray(plain["anyOf"])) return "other";
    if (Array.isArray(plain["allOf"])) return plain["allOf"].length === 1 ? this.parameterKind(plain["allOf"][0], depth + 1) : "other";
    if (Array.isArray(plain["enum"])) return "scalar";
    const type = typeName(plain);
    if (type !== undefined && SCALAR_TYPES.has(type)) return Array.isArray(plain["type"]) && plain["type"].filter((entry) => entry !== "null").length > 1 ? "other" : "scalar";
    if (type === "array") return this.parameterKind(plain["items"], depth + 1) === "scalar" ? "list" : "other";
    return "other";
  }

  /** The properties of an object parameter when each is a single value, else undefined (the schema is not a flat object). */
  flatObject(schema: Json | undefined, depth = 0): { readonly properties: Readonly<Record<string, Json>>; readonly required: readonly string[] } | undefined {
    if (!isRecord(schema) || depth > 8) return undefined;
    const ref = schema["$ref"];
    if (typeof ref === "string") return ref.startsWith(SCHEMA_REF) ? this.flatObject(this.#components[ref.slice(SCHEMA_REF.length)], depth + 1) : undefined;
    const { schema: plain } = withoutNull(schema);
    if (Array.isArray(plain["oneOf"]) || Array.isArray(plain["anyOf"]) || Array.isArray(plain["allOf"]) || isRecord(plain["additionalProperties"])) return undefined;
    const properties = plain["properties"];
    if (!isRecord(properties) || Object.keys(properties).length === 0 || (typeName(plain) ?? "object") !== "object") return undefined;
    if (!Object.values(properties).every((property) => this.parameterKind(property) === "scalar")) return undefined;
    const required = Array.isArray(plain["required"]) ? plain["required"].filter((entry): entry is string => typeof entry === "string") : [];
    return { properties, required };
  }
}
