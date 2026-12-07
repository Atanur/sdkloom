// oneOf: a value that is one of several types told apart by their JSON kind (a string or a list of strings).

import type { Ir, PrimitiveName, TypeNode } from "./ir.ts";

/** What JSON calls a value; the variants of a oneOf each have another one. */
export type JsonKind = "string" | "number" | "boolean" | "array" | "object";

/** The JSON kinds in the order generators test them. */
export const JSON_KINDS: readonly JsonKind[] = ["string", "number", "boolean", "array", "object"];

/** The primitives that cannot be a oneOf variant: decimals travel as strings or numbers, an int64 and an int are both JSON numbers, the rest are not JSON values. */
export const NOT_ONE_OF_PRIMITIVES: ReadonlySet<PrimitiveName> = new Set<PrimitiveName>(["decimal", "int64", "bytes", "stream", "multipart"]);

const PRIMITIVE_KIND: Readonly<Partial<Record<PrimitiveName, JsonKind>>> = {
  string: "string",
  secret: "string",
  datetime: "string",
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
