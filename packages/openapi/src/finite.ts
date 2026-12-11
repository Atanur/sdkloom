// Which component schemas have no finite value: a schema whose required, non-null properties lead back to itself
// (`Node { next: Node }`). The IR refuses such a type, so the importer must not close a cycle through those properties.

import { isRecord, mergeAllOf, SCHEMA_REF, withoutNull, type Json, type Schema } from "./json.ts";

const MAX_DEPTH = 8;

/** The names of the component schemas no finite value can have. */
export function infiniteComponents(components: Readonly<Record<string, Json>>): ReadonlySet<string> {
  const buildable = new Set<string>();

  /** A component the importer declares as a named constant (a model, a union or a oneOf), unlike a list, map or enum. */
  const named = (schema: Schema): boolean => {
    if (isRecord(schema["properties"]) || Array.isArray(schema["oneOf"]) || Array.isArray(schema["anyOf"])) return true;
    return Array.isArray(schema["allOf"]) && Object.keys(mergeAllOf(components, schema)["properties"] as Schema).length > 0;
  };

  const properties = (schema: Schema): boolean => {
    const props = isRecord(schema["properties"]) ? schema["properties"] : {};
    const required = Array.isArray(schema["required"]) ? schema["required"] : [];
    return required.every((name) => typeof name !== "string" || props[name] === undefined || hasValue(props[name], 0));
  };

  /** Whether a value of this schema can be written down without needing a component that has none yet. */
  const hasValue = (node: Json | undefined, depth: number): boolean => {
    if (!isRecord(node) || depth > MAX_DEPTH) return true;
    const { schema, nullable } = withoutNull(node);
    if (nullable) return true;
    const ref = schema["$ref"];
    if (typeof ref === "string") {
      const target = ref.startsWith(SCHEMA_REF) ? components[ref.slice(SCHEMA_REF.length)] : undefined;
      if (!isRecord(target) || withoutNull(target).nullable) return true;
      return named(withoutNull(target).schema) ? buildable.has(ref.slice(SCHEMA_REF.length)) : hasValue(target, depth + 1);
    }
    return componentValue(schema, depth);
  };

  const componentValue = (schema: Schema, depth: number): boolean => {
    const options = schema["oneOf"] ?? schema["anyOf"];
    if (Array.isArray(options) && !isRecord(schema["properties"])) return options.some((option) => hasValue(option, depth + 1));
    if (Array.isArray(schema["allOf"])) {
      const merged = mergeAllOf(components, schema);
      if (Object.keys(merged["properties"] as Schema).length > 0) return properties(merged);
      return hasValue(schema["allOf"][0], depth + 1);
    }
    return isRecord(schema["properties"]) ? properties(schema) : true;
  };

  const names = Object.keys(components);
  for (let changed = true; changed; ) {
    changed = false;
    for (const name of names) {
      if (buildable.has(name)) continue;
      const target = components[name];
      if (!isRecord(target) || withoutNull(target).nullable || componentValue(withoutNull(target).schema, 0)) {
        buildable.add(name);
        changed = true;
      }
    }
  }
  return new Set(names.filter((name) => !buildable.has(name)));
}
