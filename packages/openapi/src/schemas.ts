// OpenAPI schemas (3.0 and 3.1) as sdkloom type expressions: t.* calls, models and unions, declared before use.
//
// Every expression this file returns is one the IR accepts in the place it is used: nullable only where sdkloom allows it
// (a model field, an operation result), oneOf only as a model field, enums with at least one distinct non-empty string.

import type { Diagnostics } from "./diagnostics.ts";
import { key, pascal, str, unique } from "./names.ts";

export type Json = null | boolean | number | string | readonly Json[] | { readonly [name: string]: Json };
export type Schema = { readonly [name: string]: Json };

export function isRecord(value: unknown): value is Schema {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const SCHEMA_REF = "#/components/schemas/";

/** Schema keywords that have no sdkloom type; a schema using one is imported without it. */
const IGNORED_KEYWORDS = ["not", "patternProperties", "if", "const"] as const;

/**
 * Where a type is used: inside a model (bytes are not allowed there), as a whole body or result, or as the items of a
 * list that is a whole body or result (a oneOf needs a model field, so it is not used there either).
 */
export type Place = "field" | "body" | "list-body";

/**
 * Which way a schema travels. readOnly properties exist only in responses and writeOnly ones only in requests, so a model
 * that has either (directly or through the models it uses) is declared once per direction.
 */
export type Direction = "request" | "response";

/** "keep": the type may be null (a model field, an operation result); "drop": it may not, and a null is reported. */
export type Nulls = "keep" | "drop";

export interface TypeOptions {
  readonly place?: Place;
  readonly nulls?: Nulls;
  readonly direction?: Direction;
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

/**
 * Turns schemas into sdkloom code. Component schemas that are objects or unions become named constants, emitted in
 * dependency order (a cycle is broken with a warning: sdkloom definitions cannot refer to themselves yet).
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
  #direction: Direction = "response";
  readonly #declared = new Map<string, string>();
  /** The constants declared as models (a union's variants must be one). */
  readonly #models = new Set<string>();
  readonly #inProgress = new Set<string>();
  readonly #inlining = new Set<string>();
  readonly #taken = new Set<string>(["model", "union", "t", "sdk", "get", "post", "put", "patch", "del", "page"]);
  /** Component schemas used as variants of a discriminated union: their models leave the discriminator out. */
  readonly #variantTags = new Map<string, string>();
  /** How many integer schemas declare format int64: they are imported as t.int(), see `summary`. */
  #int64Schemas = 0;

  constructor(components: Readonly<Record<string, Json>>, diagnostics: Diagnostics, modelNames: ReadonlyMap<string, string> = new Map()) {
    this.#components = components;
    this.#diagnostics = diagnostics;
    this.#modelNames = modelNames;
    this.#directional = directionalComponents(components);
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

  /** The `{ doc: … }` options of a schema with a description, as code ("" without one). */
  #doc(schema: Schema): string {
    const text = typeof schema["description"] === "string" ? schema["description"] : typeof schema["title"] === "string" ? schema["title"] : undefined;
    return text === undefined || text.trim() === "" ? "" : `{ doc: ${str(text.trim())} }`;
  }

  /** A schema with "null" removed from its types, and whether null was allowed (3.0 nullable or 3.1 type arrays). */
  #withoutNull(schema: Schema): { readonly schema: Schema; readonly nullable: boolean } {
    const type = schema["type"];
    if (Array.isArray(type) && type.includes("null")) {
      const rest = type.filter((entry) => entry !== "null");
      return { schema: { ...schema, type: rest.length === 1 ? (rest[0] ?? null) : rest }, nullable: true };
    }
    const options = schema["oneOf"] ?? schema["anyOf"];
    if (Array.isArray(options) && options.length === 2 && options.some((option) => isRecord(option) && option["type"] === "null")) {
      const other = options.find((option) => !(isRecord(option) && option["type"] === "null"));
      if (isRecord(other)) return { schema: { ...other, ...(schema["description"] === undefined ? {} : { description: schema["description"] }) }, nullable: true };
    }
    return { schema, nullable: schema["nullable"] === true };
  }

  /**
   * The code of a type: `t.string()`, `t.list(Pet)`, a model constant, … `hint` names inline models. A nullable type is
   * wrapped in t.nullable when `nulls` is "keep" (the default); otherwise it is read as non-null and the null is reported.
   */
  type(input: Json | undefined, hint: string, options: TypeOptions = {}): string {
    const previous = this.#direction;
    if (options.direction !== undefined) this.#direction = options.direction;
    try {
      const { code, nullable } = this.#typed(input, hint, options.place ?? "field");
      if (!nullable) return code;
      // A byte body cannot be null, and the IR refuses a nullable bytes result.
      if ((options.nulls ?? "keep") === "keep" && !code.startsWith("t.bytes(")) return `t.nullable(${code})`;
      this.#warn("nullable-dropped", hint, `${hint}: null is not supported here (list items, map values, request bodies, parameters, events and error bodies cannot be null); read as ${code}`);
      return code;
    } finally {
      this.#direction = previous;
    }
  }

  /** A type nested in a list, a map or a union: never null. */
  #nested(input: Json | undefined, hint: string, place: Place): string {
    return this.type(input, hint, { place, nulls: "drop" });
  }

  #typed(input: Json | undefined, hint: string, place: Place): Typed {
    if (!isRecord(input)) {
      this.#warn("schema-missing", hint, `${hint}: no schema; used a map of strings`);
      return { code: "t.map(t.string())", nullable: false };
    }
    const { schema, nullable } = this.#withoutNull(input);
    for (const keyword of IGNORED_KEYWORDS) {
      if (schema[keyword] !== undefined) this.#warn("schema-keyword-ignored", hint, `${hint}: ${keyword} is not supported; left out`, { [keyword]: schema[keyword] });
    }
    const inner = this.#nonNull(schema, hint, place);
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

  #nonNull(schema: Schema, hint: string, place: Place): Typed {
    const ref = schema["$ref"];
    if (typeof ref === "string") return this.#ref(ref, hint, place);
    const doc = this.#doc(schema);
    if (Array.isArray(schema["allOf"])) {
      const single = this.#singlePart(schema);
      if (single !== undefined) return this.#typed(single, hint, place);
      // allOf of a single nullable component is that component and stays nullable.
      const only = schema["allOf"].length === 1 ? schema["allOf"][0] : undefined;
      const inherited = isRecord(only) && typeof only["$ref"] === "string" && this.#nullableRef(only["$ref"]);
      return { code: this.#declareInline(hint, (constant) => this.#model(constant, this.#merge(schema), doc)), nullable: inherited };
    }
    if (Array.isArray(schema["oneOf"]) || Array.isArray(schema["anyOf"])) return this.#union(schema, hint, place);
    if (Array.isArray(schema["enum"])) {
      const values = this.#enumValues(schema, hint);
      if (values.length === 0) return this.#nonNull({ ...schema, enum: null }, hint, place);
      return this.#plain(`t.enum([${values.map(str).join(", ")}]${doc === "" ? "" : `, ${doc}`})`);
    }
    if (Array.isArray(schema["type"]) && schema["type"].length > 1) {
      this.#warn("multiple-types", hint, `${hint}: a schema of the types ${schema["type"].map(String).join(", ")} was read as ${String(schema["type"][0])}`, schema);
    }
    const type = Array.isArray(schema["type"]) ? schema["type"][0] : schema["type"];
    switch (type) {
      case "string":
        if (schema["format"] === "date-time") return this.#plain(`t.datetime(${doc})`);
        if (schema["format"] === "binary") {
          if (place === "body") return this.#plain(`t.bytes(${doc})`);
          this.#warn("binary-in-model", hint, `${hint}: binary data inside a model is not supported; used a string (send files as multipart)`, schema);
        }
        return this.#plain(`t.string(${doc})`);
      case "integer":
        if (schema["format"] === "int64") this.#int64Schemas += 1;
        return this.#plain(`t.int(${doc})`);
      case "number":
        return this.#plain(`t.number(${doc})`);
      case "boolean":
        return this.#plain(`t.bool(${doc})`);
      case "array":
        return this.#plain(`t.list(${this.#nested(schema["items"] ?? undefined, `${hint}Item`, place === "field" ? "field" : "list-body")}${doc === "" ? "" : `, ${doc}`})`);
      case "object":
      case undefined: {
        const properties = schema["properties"];
        if (isRecord(properties) && Object.keys(properties).length > 0) return this.#plain(this.#declareInline(hint, (constant) => this.#model(constant, schema, doc)));
        const extra = schema["additionalProperties"];
        if (isRecord(extra)) return this.#plain(`t.map(${this.#nested(extra, `${hint}Value`, place === "field" ? "field" : "list-body")}${doc === "" ? "" : `, ${doc}`})`);
        this.#warn("free-form-object", hint, `${hint}: a free-form ${type === undefined ? "value" : "object"}; used a map of strings`, schema);
        return this.#plain(`t.map(t.string()${doc === "" ? "" : `, ${doc}`})`);
      }
      default:
        this.#warn("unsupported-type", hint, `${hint}: unsupported type ${JSON.stringify(type)}; used a string`, schema);
        return this.#plain(`t.string(${doc})`);
    }
  }

  /** Whether the component schema a $ref names is nullable. */
  #nullableRef(ref: string): boolean {
    const target = ref.startsWith(SCHEMA_REF) ? this.#components[ref.slice(SCHEMA_REF.length)] : undefined;
    return isRecord(target) && this.#withoutNull(target).nullable;
  }

  /** The key a component is declared under: one per direction when it has readOnly or writeOnly properties. */
  #key(name: string): string {
    return this.#directional.has(name) ? `${name}\u0000${this.#direction}` : name;
  }

  /** A $ref: a component that is an object or union becomes its constant, anything else is inlined. */
  #ref(ref: string, hint: string, place: Place): Typed {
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
    const { schema, nullable } = this.#withoutNull(target);
    const discriminator = schema["discriminator"];
    const union =
      (Array.isArray(schema["oneOf"]) || Array.isArray(schema["anyOf"])) &&
      isRecord(discriminator) &&
      typeof discriminator["propertyName"] === "string";
    const named = isRecord(schema["properties"]) || (Array.isArray(schema["allOf"]) && this.#singlePart(schema) === undefined) || union;
    if (!named) {
      // Inlined (a list, a map, an enum…): a schema that contains itself cannot be inlined.
      const marker = this.#key(name);
      if (this.#inlining.has(marker)) {
        this.#warn("recursive-schema", hint, `${hint}: ${name} refers back to itself; sdkloom definitions cannot be recursive yet, so this reference is a map of strings`, { $ref: `${SCHEMA_REF}${name}` });
        return this.#plain("t.map(t.string())");
      }
      this.#inlining.add(marker);
      const typed = this.#typed(target, pascal(name), place);
      this.#inlining.delete(marker);
      return typed;
    }
    return { code: this.#declareComponent(name, schema, hint), nullable };
  }

  #declareComponent(name: string, schema: Schema, hint: string): string {
    const marker = this.#key(name);
    const existing = this.#declared.get(marker);
    if (existing !== undefined) return existing;
    if (this.#inProgress.has(marker)) {
      this.#warn("recursive-schema", hint, `${hint}: ${name} refers back to itself; sdkloom definitions cannot be recursive yet, so this reference is a map of strings`, { $ref: `${SCHEMA_REF}${name}` });
      return "t.map(t.string())";
    }
    this.#inProgress.add(marker);
    const suffix = this.#directional.has(name) && this.#direction === "request" ? "Input" : "";
    const constant = unique(`${pascal(this.#modelNames.get(name) ?? name)}${suffix}`, this.#taken);
    const doc = this.#doc(schema);
    const discriminator = schema["discriminator"];
    const union = Array.isArray(schema["oneOf"]) || Array.isArray(schema["anyOf"]);
    const discriminated = union && isRecord(discriminator) && typeof discriminator["propertyName"] === "string";
    if (union && !discriminated) {
      this.#warn("union-approximated", name, `${name}: oneOf/anyOf without a discriminator; used the schema's properties and left the union out`, schema);
    }
    const code = discriminated
      ? this.#unionDeclaration(constant, schema, doc)
      : this.#model(constant, Array.isArray(schema["allOf"]) ? this.#merge(schema) : schema, doc, this.#variantTags.get(name));
    this.declarations.push(`const ${constant} = ${code};`);
    if (code.startsWith("model(")) this.#models.add(constant);
    this.#inProgress.delete(marker);
    this.#declared.set(marker, constant);
    return constant;
  }

  #declareInline(hint: string, build: (constant: string) => string): string {
    const constant = unique(pascal(hint), this.#taken);
    const code = build(constant);
    this.declarations.push(`const ${constant} = ${code};`);
    if (code.startsWith("model(")) this.#models.add(constant);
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

  /** allOf: the properties and required lists of every part (refs resolved), in order. */
  #merge(schema: Schema): Schema {
    const properties: Record<string, Json> = {};
    const required: string[] = [];
    const add = (part: Json): void => {
      if (!isRecord(part)) return;
      const ref = part["$ref"];
      if (typeof ref === "string" && ref.startsWith(SCHEMA_REF)) {
        add(this.#components[ref.slice(SCHEMA_REF.length)] ?? null);
        return;
      }
      if (Array.isArray(part["allOf"])) part["allOf"].forEach(add);
      if (isRecord(part["properties"])) Object.assign(properties, part["properties"]);
      if (Array.isArray(part["required"])) required.push(...part["required"].filter((entry): entry is string => typeof entry === "string"));
    };
    add(schema);
    return { ...schema, allOf: null, properties, required };
  }

  /** A property left out of the model of this direction: readOnly ones are not sent, writeOnly ones never come back. */
  #leftOut(property: Json): boolean {
    return flagged(this.#components, property, this.#direction === "request" ? "readOnly" : "writeOnly");
  }

  /** `model("Name", { … })`: required properties as they are, the others optional. */
  #model(constant: string, schema: Schema, doc: string, without?: string): string {
    const properties = isRecord(schema["properties"]) ? schema["properties"] : {};
    const required = new Set(Array.isArray(schema["required"]) ? schema["required"].filter((entry): entry is string => typeof entry === "string") : []);
    const fields = Object.entries(properties)
      .filter(([name, property]) => name !== without && !this.#leftOut(property))
      .map(([name, property]) => {
        const type = this.type(property, `${constant}${pascal(name)}`);
        return `${key(name)}: ${required.has(name) ? type : `t.optional(${type})`}`;
      });
    return `model(${str(constant)}, { ${fields.join(", ")} }${doc === "" ? "" : `, ${doc}`})`;
  }

  /** oneOf/anyOf with a discriminator over component models becomes a union; anything else falls back with a warning. */
  #union(schema: Schema, hint: string, place: Place): Typed {
    const discriminator = schema["discriminator"];
    if (isRecord(discriminator) && typeof discriminator["propertyName"] === "string") {
      return this.#plain(this.#declareInline(hint, (constant) => this.#unionDeclaration(constant, schema, this.#doc(schema))));
    }
    const options = (schema["oneOf"] ?? schema["anyOf"]) as readonly Json[];
    const distinct = place === "field" ? this.#distinctKinds(options) : undefined;
    if (distinct !== undefined) return this.#plain(`t.oneOf(${options.map((option, index) => this.#nested(option, `${hint}Option${index + 1}`, "field")).join(", ")})`);
    this.#warn("union-approximated", hint, `${hint}: oneOf/anyOf without a discriminator is only supported for options of different JSON kinds (a string or a list, say) in a model field; used its first option`, schema);
    return this.#typed(options[0] ?? null, hint, place);
  }

  /** The JSON kinds of the options when there are at least two, all of them known and all different; otherwise undefined. */
  #distinctKinds(options: readonly Json[]): readonly string[] | undefined {
    const kinds = options.map((option) => this.#jsonKind(option, 0));
    if (options.length < 2 || kinds.some((kind) => kind === undefined)) return undefined;
    return new Set(kinds).size === kinds.length ? (kinds as string[]) : undefined;
  }

  /** What a value of this schema is in JSON, or undefined when it cannot be one variant of a oneOf. */
  #jsonKind(schema: Json, depth: number): string | undefined {
    if (!isRecord(schema) || depth > 8) return undefined;
    const ref = schema["$ref"];
    if (typeof ref === "string") return ref.startsWith(SCHEMA_REF) ? this.#jsonKind(this.#components[ref.slice(SCHEMA_REF.length)] ?? null, depth + 1) : undefined;
    const { schema: plain, nullable } = this.#withoutNull(schema);
    // Nullable variants cannot be told apart from an absent one; they are not variants of a oneOf.
    if (nullable) return undefined;
    if (isRecord(plain["discriminator"])) return Array.isArray(plain["oneOf"] ?? plain["anyOf"]) ? "object" : undefined;
    if (Array.isArray(plain["oneOf"]) || Array.isArray(plain["anyOf"])) return undefined;
    if (Array.isArray(plain["allOf"])) return "object";
    if (Array.isArray(plain["enum"])) return plain["enum"].every((value) => typeof value === "string") ? "string" : undefined;
    const type = Array.isArray(plain["type"]) ? (plain["type"].length === 1 ? plain["type"][0] : undefined) : plain["type"];
    if (type === "string") return plain["format"] === "binary" ? undefined : "string";
    if (type === "integer" || type === "number") return "number";
    if (type === "boolean") return "boolean";
    if (type === "array") return "array";
    if (type === "object" || (type === undefined && isRecord(plain["properties"]))) return isRecord(plain["properties"]) && Object.keys(plain["properties"]).length > 0 ? "object" : isRecord(plain["additionalProperties"]) ? "object" : undefined;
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
      const code = this.#ref(ref, constant, "field").code;
      // A variant is a model: a reference that became a map (recursion) or is itself a union or a plain type is not one.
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
    const { schema: plain } = this.#withoutNull(schema);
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
    const { schema: plain } = this.#withoutNull(schema);
    if (Array.isArray(plain["oneOf"]) || Array.isArray(plain["anyOf"]) || Array.isArray(plain["allOf"]) || isRecord(plain["additionalProperties"])) return undefined;
    const properties = plain["properties"];
    if (!isRecord(properties) || Object.keys(properties).length === 0 || (typeName(plain) ?? "object") !== "object") return undefined;
    if (!Object.values(properties).every((property) => this.parameterKind(property) === "scalar")) return undefined;
    const required = Array.isArray(plain["required"]) ? plain["required"].filter((entry): entry is string => typeof entry === "string") : [];
    return { properties, required };
  }
}
