// The JSON values an OpenAPI document is made of.

export type Json = null | boolean | number | string | readonly Json[] | { readonly [name: string]: Json };
export type Schema = { readonly [name: string]: Json };

export function isRecord(value: unknown): value is Schema {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The prefix of a $ref to a component schema. */
export const SCHEMA_REF = "#/components/schemas/";

/** A schema with "null" removed from its types, and whether null was allowed (3.0 nullable or 3.1 type arrays). */
export function withoutNull(schema: Schema): { readonly schema: Schema; readonly nullable: boolean } {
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

/** allOf: the properties and required lists of every part (refs resolved), in order. */
export function mergeAllOf(components: Readonly<Record<string, Json>>, schema: Schema): Schema {
  const properties: Record<string, Json> = {};
  const required: string[] = [];
  const add = (part: Json): void => {
    if (!isRecord(part)) return;
    const ref = part["$ref"];
    if (typeof ref === "string" && ref.startsWith(SCHEMA_REF)) {
      add(components[ref.slice(SCHEMA_REF.length)] ?? null);
      return;
    }
    if (Array.isArray(part["allOf"])) part["allOf"].forEach(add);
    if (isRecord(part["properties"])) Object.assign(properties, part["properties"]);
    if (Array.isArray(part["required"])) required.push(...part["required"].filter((entry): entry is string => typeof entry === "string"));
  };
  add(schema);
  return { ...schema, allOf: null, properties, required };
}
