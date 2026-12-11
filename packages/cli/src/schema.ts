// Schema round-trip: deterministic samples for every model and union, decoded and re-encoded by each generated SDK.
// A sample must come back unchanged in every language: unicode, long decimals, null, unknown fields and variants.

import { kindOfVariant, variantLabel, wireName, type Field, type Ir, type PrimitiveName, type TypeNode } from "@sdkloom/ir";

export interface SchemaSample {
  /** "Order", "PaymentMethod.card" or "PaymentMethod.unknown". */
  readonly id: string;
  /** The named type that decodes the sample. */
  readonly type: string;
  readonly union: boolean;
  /** An object for a model or union; any JSON value for a oneOf. */
  readonly value: unknown;
}

const TEXT = 'çğüşöı 🚀 "quoted" \\ tab\t';
const EXTRA = { sdkloomExtra: { nested: [1, "x", null, true] } };
const UNKNOWN_TAG = "sdkloom-unknown";

const PRIMITIVE: Readonly<Partial<Record<PrimitiveName, unknown>>> = {
  string: TEXT,
  secret: "s3cr3t",
  datetime: "2026-12-05T10:00:00.123+03:00",
  date: "2026-02-28",
  uuid: "123e4567-e89b-12d3-a456-426614174000",
  // Base64 of the bytes 0x00 0xff 0xfe 0x41: padding and both characters past "z".
  bytes: "AP/+QQ==",
  unknown: { nested: [1, "x", null, true, { "ü": 0.5 }], empty: {} },
  decimal: "-12345678901234567890.10",
  int: 42,
  // The largest 64-bit integer: a double would round it, so every SDK must carry its digits.
  int64: 9223372036854775807n,
  number: 0.5,
  bool: false,
};

function sampleOf(ir: Ir, node: TypeNode, path: string, stack: readonly string[]): unknown {
  switch (node.kind) {
    case "primitive": {
      const value = PRIMITIVE[node.name];
      if (value === undefined) throw new Error(`${path}: ${node.name} has no JSON sample`);
      return value;
    }
    case "enum":
      return node.values[0] ?? "";
    // A list or map of a type that is being sampled already (a tree's children) stays empty, so the sample ends.
    case "list":
      return node.item.kind === "ref" && stack.includes(node.item.name) ? [] : [sampleOf(ir, node.item, `${path}[]`, stack)];
    case "map":
      return node.value.kind === "ref" && stack.includes(node.value.name) ? {} : { "key ü": sampleOf(ir, node.value, `${path}{}`, stack) };
    case "ref": {
      if (stack.includes(node.name)) throw new Error(`${path}: recursive type ${node.name} needs an optional field to stop at`);
      const named = ir.types.find((candidate) => candidate.name === node.name);
      if (named === undefined) throw new Error(`${path}: unknown type ${node.name}`);
      return sampleOf(ir, named.type, node.name, [...stack, node.name]);
    }
    case "object":
      return objectSample(ir, node.fields, path, stack, false);
    case "oneOf": {
      const first = node.variants[0];
      if (first === undefined) throw new Error(`${path}: a oneOf needs a variant`);
      return sampleOf(ir, first, path, stack);
    }
    case "union": {
      const first = node.variants[0];
      if (first === undefined) throw new Error(`${path}: a union needs a variant`);
      return { ...(sampleOf(ir, { kind: "ref", name: first.type }, path, stack) as object), [node.discriminator]: first.tag };
    }
  }
}

/** Every field present; nullable fields are null. Top-level samples also carry an unknown field. */
function objectSample(ir: Ir, fields: readonly Field[], path: string, stack: readonly string[], extra: boolean): Record<string, unknown> {
  const entries = fields.flatMap((item): [string, unknown][] => {
    if (item.nullable) return [[wireName(item), null]];
    const recursive = item.type.kind === "ref" && stack.includes(item.type.name);
    if (recursive && item.optional) return [];
    return [[wireName(item), sampleOf(ir, item.type, `${path}.${item.name}`, stack)]];
  });
  return { ...Object.fromEntries(entries), ...(extra ? EXTRA : {}) };
}

/** A JSON value none of a oneOf's variants reads: a kind none has, or an object with none of their required fields. */
function unknownOneOfValue(ir: Ir, variants: readonly TypeNode[]): unknown {
  const kinds = new Set(variants.map((variant) => kindOfVariant(ir, variant)));
  if (!kinds.has("boolean")) return true;
  if (!kinds.has("number")) return 7;
  if (!kinds.has("string")) return UNKNOWN_TAG;
  if (!kinds.has("array")) return [UNKNOWN_TAG];
  // Every kind is taken; an object that has none of the object variants' required fields.
  return { ...EXTRA };
}

export function schemaSamples(ir: Ir): SchemaSample[] {
  return ir.types.flatMap((named): SchemaSample[] => {
    const type = named.type;
    if (type.kind === "object") {
      return [{ id: named.name, type: named.name, union: false, value: objectSample(ir, type.fields, named.name, [named.name], true) }];
    }
    if (type.kind === "oneOf") {
      // One sample per variant, so every JSON kind is decoded and encoded back, and one no variant matches, which
      // every SDK keeps as an unknown value and writes back unchanged.
      const variants = type.variants.map((variant): SchemaSample => ({ id: `${named.name}.${variantLabel(variant)}`, type: named.name, union: true, value: sampleOf(ir, variant, named.name, [named.name]) as never }));
      return [...variants, { id: `${named.name}.unknown`, type: named.name, union: true, value: unknownOneOfValue(ir, type.variants) }];
    }
    if (type.kind !== "union") return [];
    const variants = type.variants.map((variant): SchemaSample => {
      const target = ir.types.find((candidate) => candidate.name === variant.type);
      if (target?.type.kind !== "object") throw new Error(`types.${named.name}: variant ${variant.tag} must be an object type`);
      const fields = objectSample(ir, target.type.fields, `${named.name}.${variant.tag}`, [named.name, variant.type], true);
      return { id: `${named.name}.${variant.tag}`, type: named.name, union: true, value: { ...fields, [type.discriminator]: variant.tag } };
    });
    return [...variants, { id: `${named.name}.unknown`, type: named.name, union: true, value: { [type.discriminator]: UNKNOWN_TAG, ...EXTRA } }];
  });
}
