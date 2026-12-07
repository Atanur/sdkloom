// OpenAPI schemas (3.0 and 3.1) as sdkloom type expressions: t.* calls, models and unions, declared before use.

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
  readonly #declared = new Map<string, string>();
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

  /** The code of a type: `t.string()`, `t.list(Pet)`, a model constant, … `hint` names inline models. */
  type(input: Json | undefined, hint: string, place: Place = "field"): string {
    if (!isRecord(input)) {
      this.#warn("schema-missing", hint, `${hint}: no schema; used a map of strings`);
      return "t.map(t.string())";
    }
    const { schema, nullable } = this.#withoutNull(input);
    for (const keyword of IGNORED_KEYWORDS) {
      if (schema[keyword] !== undefined) this.#warn("schema-keyword-ignored", hint, `${hint}: ${keyword} is not supported; left out`, { [keyword]: schema[keyword] });
    }
    const code = this.#nonNull(schema, hint, place);
    return nullable ? `t.nullable(${code})` : code;
  }

  #nonNull(schema: Schema, hint: string, place: Place): string {
    const ref = schema["$ref"];
    if (typeof ref === "string") return this.#ref(ref, hint, place);
    const doc = this.#doc(schema);
    if (Array.isArray(schema["allOf"])) {
      const single = this.#singlePart(schema);
      if (single !== undefined) return this.type(single, hint, place);
      return this.#declareInline(hint, (constant) => this.#model(constant, this.#merge(schema), doc));
    }
    if (Array.isArray(schema["oneOf"]) || Array.isArray(schema["anyOf"])) return this.#union(schema, hint, place);
    if (Array.isArray(schema["enum"])) {
      const values = schema["enum"].filter((value): value is string => typeof value === "string");
      if (values.length === 0) {
        this.#warn("enum-non-string", hint, `${hint}: only string enums are supported; used the base type`, schema);
        return this.#nonNull({ ...schema, enum: null }, hint, place);
      }
      return `t.enum([${values.map(str).join(", ")}]${doc === "" ? "" : `, ${doc}`})`;
    }
    if (Array.isArray(schema["type"]) && schema["type"].length > 1) {
      this.#warn("multiple-types", hint, `${hint}: a schema of the types ${schema["type"].map(String).join(", ")} was read as ${String(schema["type"][0])}`, schema);
    }
    const type = Array.isArray(schema["type"]) ? schema["type"][0] : schema["type"];
    switch (type) {
      case "string":
        if (schema["format"] === "date-time") return `t.datetime(${doc})`;
        if (schema["format"] === "binary") {
          if (place === "body") return `t.bytes(${doc})`;
          this.#warn("binary-in-model", hint, `${hint}: binary data inside a model is not supported; used a string (send files as multipart)`, schema);
        }
        return `t.string(${doc})`;
      case "integer":
        if (schema["format"] === "int64") this.#int64Schemas += 1;
        return `t.int(${doc})`;
      case "number":
        return `t.number(${doc})`;
      case "boolean":
        return `t.bool(${doc})`;
      case "array":
        return `t.list(${this.type(schema["items"] ?? undefined, `${hint}Item`, place === "field" ? "field" : "list-body")}${doc === "" ? "" : `, ${doc}`})`;
      case "object":
      case undefined: {
        const properties = schema["properties"];
        if (isRecord(properties) && Object.keys(properties).length > 0) return this.#declareInline(hint, (constant) => this.#model(constant, schema, doc));
        const extra = schema["additionalProperties"];
        if (isRecord(extra)) return `t.map(${this.type(extra, `${hint}Value`)}${doc === "" ? "" : `, ${doc}`})`;
        this.#warn("free-form-object", hint, `${hint}: a free-form ${type === undefined ? "value" : "object"}; used a map of strings`, schema);
        return `t.map(t.string()${doc === "" ? "" : `, ${doc}`})`;
      }
      default:
        this.#warn("unsupported-type", hint, `${hint}: unsupported type ${JSON.stringify(type)}; used a string`, schema);
        return `t.string(${doc})`;
    }
  }

  /** A $ref: a component that is an object or union becomes its constant, anything else is inlined. */
  #ref(ref: string, hint: string, place: Place): string {
    if (!ref.startsWith(SCHEMA_REF)) {
      this.#warn("ref-external", hint, `${hint}: ${ref} is not a component schema; used a map of strings`, { $ref: ref });
      return "t.map(t.string())";
    }
    const name = ref.slice(SCHEMA_REF.length);
    const target = this.#components[name];
    if (!isRecord(target)) {
      this.#warn("ref-missing", hint, `${hint}: ${ref} does not exist; used a map of strings`, { $ref: ref });
      return "t.map(t.string())";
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
      if (this.#inlining.has(name)) {
        this.#warn("recursive-schema", hint, `${hint}: ${name} refers back to itself; sdkloom definitions cannot be recursive yet, so this reference is a map of strings`, { $ref: `${SCHEMA_REF}${name}` });
        return "t.map(t.string())";
      }
      this.#inlining.add(name);
      const code = this.type(target, pascal(name), place);
      this.#inlining.delete(name);
      return code;
    }
    const constant = this.#declareComponent(name, schema, hint);
    return nullable ? `t.nullable(${constant})` : constant;
  }

  #declareComponent(name: string, schema: Schema, hint: string): string {
    const existing = this.#declared.get(name);
    if (existing !== undefined) return existing;
    if (this.#inProgress.has(name)) {
      this.#warn("recursive-schema", hint, `${hint}: ${name} refers back to itself; sdkloom definitions cannot be recursive yet, so this reference is a map of strings`, { $ref: `${SCHEMA_REF}${name}` });
      return "t.map(t.string())";
    }
    this.#inProgress.add(name);
    const constant = unique(pascal(this.#modelNames.get(name) ?? name), this.#taken);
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
    this.#inProgress.delete(name);
    this.#declared.set(name, constant);
    return constant;
  }

  #declareInline(hint: string, build: (constant: string) => string): string {
    const constant = unique(pascal(hint), this.#taken);
    this.declarations.push(`const ${constant} = ${build(constant)};`);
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

  /** `model("Name", { … })`: required properties as they are, the others optional. */
  #model(constant: string, schema: Schema, doc: string, without?: string): string {
    const properties = isRecord(schema["properties"]) ? schema["properties"] : {};
    const required = new Set(Array.isArray(schema["required"]) ? schema["required"].filter((entry): entry is string => typeof entry === "string") : []);
    const fields = Object.entries(properties)
      .filter(([name]) => name !== without)
      .map(([name, property]) => {
        const type = this.type(property, `${constant}${pascal(name)}`);
        return `${key(name)}: ${required.has(name) ? type : `t.optional(${type})`}`;
      });
    return `model(${str(constant)}, { ${fields.join(", ")} }${doc === "" ? "" : `, ${doc}`})`;
  }

  /** oneOf/anyOf with a discriminator over component models becomes a union; anything else falls back with a warning. */
  #union(schema: Schema, hint: string, place: Place): string {
    const discriminator = schema["discriminator"];
    if (isRecord(discriminator) && typeof discriminator["propertyName"] === "string") {
      return this.#declareInline(hint, (constant) => this.#unionDeclaration(constant, schema, this.#doc(schema)));
    }
    const options = (schema["oneOf"] ?? schema["anyOf"]) as readonly Json[];
    const distinct = place === "field" ? this.#distinctKinds(options) : undefined;
    if (distinct !== undefined) return `t.oneOf(${options.map((option, index) => this.type(option, `${hint}Option${index + 1}`)).join(", ")})`;
    this.#warn("union-approximated", hint, `${hint}: oneOf/anyOf without a discriminator is only supported for options of different JSON kinds (a string or a list, say) in a model field; used its first option`, schema);
    return this.type(options[0] ?? null, hint, place);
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
      variants.push(`${key(tagOf.get(ref) ?? name)}: ${this.#ref(ref, constant, "field")}`);
    }
    return `union(${str(constant)}, ${str(property)}, { ${variants.join(", ")} }${doc === "" ? "" : `, ${doc}`})`;
  }
}
