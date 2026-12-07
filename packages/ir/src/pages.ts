// What a paginated operation's iterator yields, shared by the generators.

import type { Field, Ir, NamedType, Operation, Pagination, Param, TypeNode, Wait } from "./ir.ts";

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

/** The body field a cursor sets (field names, outermost first), or undefined when the cursor is a query parameter. */
export function bodyCursorPath(paginate: Pagination): readonly string[] | undefined {
  return paginate.kind === "cursor" && paginate.in === "body" ? paginate.param.split(".") : undefined;
}

/**
 * The model each segment of a body cursor's path is a field of, outermost first: the body's own model, then the model
 * of every field on the way to the cursor (the last segment is the cursor itself, a string).
 */
export function bodyCursorModels(ir: Ir, operation: Operation, path: readonly string[]): readonly string[] {
  const models: string[] = [];
  let node = operation.body;
  for (const segment of path) {
    if (node?.kind !== "ref") throw new Error(`operations.${operation.name}.paginate: the body has no model at ${segment}`);
    const model = node.name;
    models.push(model);
    const named = ir.types.find((candidate) => candidate.name === model);
    node = named?.type.kind === "object" ? named.type.fields.find((field) => field.name === segment)?.type : undefined;
  }
  return models;
}

/**
 * The parameters of the poll operation that AndWait takes from the operation's own arguments: every one except the id
 * (`wait.param`) that the operation has too, with the same name, location and type, and that is required in both or
 * optional in both. The id comes from the result.
 */
export function retainedPollParams(start: Operation, poll: Operation, wait: Wait): readonly Param[] {
  return poll.params.filter(
    (param) =>
      param.name !== wait.param &&
      start.params.some((own) => own.name === param.name && own.in === param.in && own.optional === param.optional && JSON.stringify(own.type) === JSON.stringify(param.type)),
  );
}

/** The JSON name of a model field: its `wire` name, or its own name. */
export function wireName(field: Pick<Field, "name" | "wire">): string {
  return field.wire ?? field.name;
}

/** The name a parameter goes by in HTTP (path placeholder, query key or header name): its `wire` name, or its own name. */
export function paramWireName(param: Pick<Param, "name" | "wire">): string {
  return param.wire ?? param.name;
}

function refsOf(node: TypeNode): readonly string[] {
  switch (node.kind) {
    case "ref":
      return [node.name];
    case "list":
      return refsOf(node.item);
    case "map":
      return refsOf(node.value);
    case "object":
      return node.fields.flatMap((field) => refsOf(field.type));
    case "union":
      return node.variants.map((variant) => variant.type);
    case "oneOf":
      return node.variants.flatMap(refsOf);
    default:
      return [];
  }
}

function renames(named: NamedType): boolean {
  return named.type.kind === "object" && named.type.fields.some((field) => field.wire !== undefined && field.wire !== field.name);
}

/**
 * The named types whose JSON differs from their shape in code: a field is sent under another name, or a field holds
 * such a type. Generators whose models are their JSON (TypeScript) emit an encoder for exactly these.
 */
export function wireTypes(ir: Ir): ReadonlySet<string> {
  const found = new Set(ir.types.filter(renames).map((named) => named.name));
  let grew = true;
  while (grew) {
    grew = false;
    ir.types.forEach((named) => {
      if (!found.has(named.name) && refsOf(named.type).some((name) => found.has(name))) {
        found.add(named.name);
        grew = true;
      }
    });
  }
  return found;
}

/** Whether a value of this type needs encoding before it is sent as JSON (see wireTypes). */
export function needsWire(node: TypeNode, wired: ReadonlySet<string>): boolean {
  return refsOf(node).some((name) => wired.has(name));
}
