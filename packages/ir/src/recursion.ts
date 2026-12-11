// Recursive types: a model that refers to itself, directly or through other types (a tree node, a linked list).
//
// Languages whose values hold other values in place (Go structs, Rust structs and enums) need an indirection (a
// pointer, a Box) somewhere in every cycle; recursiveField says where. Lists and maps already are one.

import type { Field, Ir, NamedType, TypeNode } from "./ir.ts";

/** The named types a type holds in place: a model's field types, a union's variants and a oneOf's variants (not through lists or maps). */
function heldRefs(node: TypeNode): readonly string[] {
  switch (node.kind) {
    case "ref":
      return [node.name];
    case "object":
      return node.fields.flatMap((field) => (field.type.kind === "ref" ? [field.type.name] : []));
    case "union":
      return node.variants.map((variant) => variant.type);
    case "oneOf":
      return node.variants.flatMap((variant) => (variant.kind === "ref" ? [variant.name] : []));
    default:
      return [];
  }
}

/** Every named type a type refers to, through lists and maps too. */
function allRefs(node: TypeNode): readonly string[] {
  switch (node.kind) {
    case "ref":
      return [node.name];
    case "list":
      return allRefs(node.item);
    case "map":
      return allRefs(node.value);
    case "object":
      return node.fields.flatMap((field) => allRefs(field.type));
    case "union":
      return node.variants.map((variant) => variant.type);
    case "oneOf":
      return node.variants.flatMap(allRefs);
    default:
      return [];
  }
}

function typeMap(types: readonly NamedType[]): ReadonlyMap<string, TypeNode> {
  return new Map(types.map((named) => [named.name, named.type]));
}

/** Whether named type `from` is `to` or reaches it by following `edges`. */
function reaches(types: ReadonlyMap<string, TypeNode>, from: string, to: string, edges: (node: TypeNode) => readonly string[]): boolean {
  const seen = new Set<string>();
  const pending = [from];
  while (pending.length > 0) {
    const name = pending.pop() as string;
    if (name === to) return true;
    if (seen.has(name)) continue;
    seen.add(name);
    const type = types.get(name);
    if (type !== undefined) pending.push(...edges(type));
  }
  return false;
}

/**
 * Whether a field of model `owner` closes a cycle of values held in place: its type is a named type that holds
 * `owner` (or is it). Go makes such a field a pointer and Rust a Box, so the struct has a finite size. Lists and maps
 * of the owner are not recursive fields.
 */
export function recursiveField(ir: Ir, owner: string, field: Pick<Field, "type">): boolean {
  return field.type.kind === "ref" && reaches(typeMap(ir.types), field.type.name, owner, heldRefs);
}

/** Whether a named type refers to itself, directly or through other types, lists and maps included. */
export function isRecursive(ir: Ir, name: string): boolean {
  const types = typeMap(ir.types);
  const start = types.get(name);
  return start !== undefined && allRefs(start).some((next) => reaches(types, next, name, allRefs));
}

/**
 * The named types no finite value can have: a model whose required, non-null field needs a value of a type that, in
 * turn, needs the model again (`Node { next: Node }`). A cycle is fine when one of its fields is optional, nullable,
 * a list or a map, or when a union or oneOf on it has another way out. Sorted by name.
 */
export function infiniteTypes(types: readonly NamedType[]): readonly string[] {
  const byName = typeMap(types);
  const finite = new Set<string>();
  const valueOf = (node: TypeNode): boolean => node.kind !== "ref" || finite.has(node.name) || !byName.has(node.name);
  const constructible = (type: TypeNode): boolean => {
    switch (type.kind) {
      case "object":
        return type.fields.every((field) => field.optional || field.nullable || valueOf(field.type));
      case "union":
        return type.variants.some((variant) => finite.has(variant.type) || !byName.has(variant.type));
      case "oneOf":
        return type.variants.some(valueOf);
      default:
        return true;
    }
  };
  let grew = true;
  while (grew) {
    grew = false;
    for (const [name, type] of byName) {
      if (!finite.has(name) && constructible(type)) {
        finite.add(name);
        grew = true;
      }
    }
  }
  return [...byName.keys()].filter((name) => !finite.has(name)).sort();
}
