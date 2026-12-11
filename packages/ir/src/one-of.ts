// oneOf: a value that is one of several types told apart by their JSON kind (a string or a list of strings).

import type { Field, Ir, PrimitiveName, TypeNode } from "./ir.ts";

/** What JSON calls a value; the variants of a oneOf each have another one. */
export type JsonKind = "string" | "number" | "boolean" | "array" | "object";

/** The JSON kinds in the order generators test them. */
export const JSON_KINDS: readonly JsonKind[] = ["string", "number", "boolean", "array", "object"];

/**
 * The primitives that cannot be a oneOf variant: decimals travel as strings or numbers, an int64 and an int are both
 * JSON numbers, unknown is any JSON value, bytes are a string no other string variant could be told apart from, and
 * the rest are not JSON values.
 */
export const NOT_ONE_OF_PRIMITIVES: ReadonlySet<PrimitiveName> = new Set<PrimitiveName>(["decimal", "int64", "bytes", "stream", "multipart", "unknown"]);

const PRIMITIVE_KIND: Readonly<Partial<Record<PrimitiveName, JsonKind>>> = {
  string: "string",
  secret: "string",
  datetime: "string",
  date: "string",
  uuid: "string",
  int: "number",
  number: "number",
  bool: "boolean",
};

/**
 * The JSON kind of a variant, or undefined when it cannot be one: a decimal, bytes, a stream, a multipart form,
 * another oneOf, or an unknown type. `kinds` maps a named type to what it is ("object", "union", "oneOf").
 */
export function variantKind(node: TypeNode, kinds: (name: string) => string | undefined): JsonKind | undefined {
  switch (node.kind) {
    case "primitive":
      return PRIMITIVE_KIND[node.name];
    case "enum":
      return "string";
    case "list":
      return "array";
    case "map":
      return "object";
    case "ref": {
      const kind = kinds(node.name);
      return kind === "object" || kind === "union" ? "object" : undefined;
    }
    default:
      return undefined;
  }
}

/** The JSON kind of a oneOf variant of a valid IR. */
export function kindOfVariant(ir: Ir, node: TypeNode): JsonKind {
  const kind = variantKind(node, (name) => ir.types.find((named) => named.name === name)?.type.kind);
  if (kind === undefined) throw new Error(`a oneOf variant of kind ${node.kind} has no JSON kind`);
  return kind;
}

function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * A name for a variant, the same in every language: "String", "StringList", "Other". It names the factory method
 * and the accessor of a variant, and the oneOf itself when the definition does not (StringOrStringList).
 */
export function variantLabel(node: TypeNode): string {
  switch (node.kind) {
    case "primitive":
      return capital(node.name);
    case "enum":
      return "Enum";
    case "list":
      return `${variantLabel(node.item)}List`;
    case "map":
      return `${variantLabel(node.value)}Map`;
    case "ref":
      return node.name;
    default:
      return capital(node.kind);
  }
}

/** The name a oneOf gets when the definition does not name it: its variants' labels joined with "Or". */
export function oneOfName(variants: readonly TypeNode[]): string {
  return variants.map(variantLabel).join("Or");
}

/** An object variant of a oneOf and the JSON names of its required fields (for a union: its discriminator). */
export interface ObjectVariant {
  readonly variant: TypeNode;
  readonly required: readonly string[];
}

function requiredNames(fields: readonly Field[]): string[] {
  return fields.filter((field) => !field.optional).map((field) => field.wire ?? field.name);
}

/**
 * The object variants of a oneOf of a valid IR, in order. A JSON object is the first of them whose required fields
 * (JSON names) it all has; validation makes sure every one can be reached. An object with none of them is an unknown
 * value, like a value of a JSON kind no variant has. A map variant requires nothing, so it reads any object.
 */
export function objectVariants(ir: Ir, node: TypeNode & { readonly kind: "oneOf" }): readonly ObjectVariant[] {
  return node.variants
    .filter((variant) => kindOfVariant(ir, variant) === "object")
    .map((variant) => {
      const named = variant.kind === "ref" ? ir.types.find((entry) => entry.name === variant.name)?.type : undefined;
      if (named?.kind === "object") return { variant, required: requiredNames(named.fields) };
      if (named?.kind === "union") return { variant, required: [named.discriminator] };
      return { variant, required: [] };
    });
}
