// What a paginated operation's iterator yields, shared by the generators.

import type { Ir, Operation, TypeNode } from "./ir.ts";

/** The item type of a paginated operation and the page field that holds the items (undefined: the result is the list). */
export function pagedItems(ir: Ir, operation: Operation): { readonly item: TypeNode; readonly field: string | undefined } {
  const paginate = operation.paginate;
  const returns = operation.returns;
  if (paginate === undefined) throw new Error(`operations.${operation.name} is not paginated`);
  if (paginate.kind === "link" && paginate.items === undefined) {
    if (returns?.kind !== "list") throw new Error(`operations.${operation.name}.paginate: the result is not a list`);
    return { item: returns.item, field: undefined };
  }
  const page = returns?.kind === "ref" ? ir.types.find((named) => named.name === returns.name) : undefined;
  const field = page?.type.kind === "object" ? page.type.fields.find((item) => item.name === paginate.items) : undefined;
  if (field === undefined || field.type.kind !== "list") throw new Error(`operations.${operation.name}.paginate: no list field ${String(paginate.items)}`);
  return { item: field.type.item, field: field.name };
}
