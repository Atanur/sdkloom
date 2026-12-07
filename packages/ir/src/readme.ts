// What the generated README of every language shows: which operations make good examples and which configuration an
// example must set. The choice is made once, from the IR, so all six READMEs tell the same story.

import type { ErrorResponse, Field, Ir, Operation, Param, ParamLocation } from "./ir.ts";

/** A value an example can write as a literal in any language. */
export interface ExampleLiteral {
  readonly type: "string" | "int" | "number" | "bool";
  readonly value: string | number | boolean;
}

/** A required parameter of an example call. */
export interface ExampleArg {
  readonly name: string;
  readonly in: ParamLocation;
  readonly literal: ExampleLiteral;
}

/** An operation called with only its required parameters. */
export interface ExampleCall {
  readonly operation: Operation;
  readonly args: readonly ExampleArg[];
}

/** A required client option an example has to set: read from an environment variable, or a plain literal. */
export interface ExampleConfig {
  readonly field: Field;
  /** The environment variable a secret or string is read from, e.g. PAYMENTS_API_KEY. */
  readonly env?: string;
  readonly literal?: ExampleLiteral;
}

export interface ReadmePlan {
  /** False when a required option has a type an example cannot write (no examples are then generated). */
  readonly ready: boolean;
  /** Every option of the middleware, once per name. */
  readonly options: readonly Field[];
  /** The required options, with what an example sets them to. */
  readonly config: readonly ExampleConfig[];
  /** A plain call of a non-paginated operation. */
  readonly call?: ExampleCall;
  /** A paginated operation, for the iterator over every item. */
  readonly paged?: ExampleCall;
  /** An operation that declares errors, with the first such error; else the plain call. */
  readonly failing?: { readonly call: ExampleCall; readonly error?: ErrorResponse };
}

const SIMPLE = new Set(["string", "int", "number", "bool"]);

/** Words of a camelCase, PascalCase, snake_case or kebab-case name. */
export function nameWords(name: string): string[] {
  return name.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|[0-9]+/g)?.map((word) => word.toLowerCase()) ?? [];
}

/** The environment variable that holds a required option in the examples: PAYMENTS_API_KEY. */
export function envVariable(ir: Ir, field: Pick<Field, "name">): string {
  return [...nameWords(ir.name), ...nameWords(field.name)].join("_").toUpperCase();
}

function literalFor(type: Field["type"], name: string): ExampleLiteral | undefined {
  if (type.kind !== "primitive" || !SIMPLE.has(type.name)) return undefined;
  if (type.name === "int") return { type: "int", value: 1 };
  if (type.name === "number") return { type: "number", value: 1.5 };
  if (type.name === "bool") return { type: "bool", value: true };
  return { type: "string", value: `example-${nameWords(name).join("-")}` };
}

/** Every middleware option once, in the order the middleware declare them. */
export function middlewareOptions(ir: Ir): Field[] {
  const fields = new Map<string, Field>();
  ir.middlewares.forEach((middleware) => middleware.config.forEach((field) => fields.set(field.name, fields.get(field.name) ?? field)));
  return [...fields.values()];
}

function configOf(ir: Ir, field: Field): ExampleConfig | undefined {
  if (field.type.kind === "primitive" && (field.type.name === "string" || field.type.name === "secret")) return { field, env: envVariable(ir, field) };
  const literal = literalFor(field.type, field.name);
  return literal === undefined ? undefined : { field, literal };
}

function argsOf(operation: Operation): ExampleArg[] | undefined {
  const args: ExampleArg[] = [];
  for (const param of operation.params as readonly Param[]) {
    if (param.optional) continue;
    const literal = literalFor(param.type, param.name);
    if (literal === undefined) return undefined;
    args.push({ name: param.name, in: param.in, literal });
  }
  return args;
}

/** An operation an example can call with literals only: no body, no event stream, simple required parameters. */
function exampleOf(operation: Operation): ExampleCall | undefined {
  if (operation.body !== undefined || operation.events !== undefined || operation.deprecated !== undefined) return undefined;
  const args = argsOf(operation);
  return args === undefined ? undefined : { operation, args };
}

export function readmePlan(ir: Ir): ReadmePlan {
  const options = middlewareOptions(ir);
  const required = options.filter((field) => !field.optional).map((field) => configOf(ir, field));
  const ready = required.every((entry) => entry !== undefined);
  const config = required.flatMap((entry) => (entry === undefined ? [] : [entry]));
  const examples = ir.operations.flatMap((operation) => {
    const call = exampleOf(operation);
    return call === undefined ? [] : [call];
  });
  const call = examples.find((entry) => entry.operation.paginate === undefined && entry.operation.returns !== undefined) ?? examples.find((entry) => entry.operation.paginate === undefined);
  const paged = examples.find((entry) => entry.operation.paginate !== undefined);
  const failing = examples.find((entry) => entry.operation.errors.length > 0) ?? call ?? paged;
  return {
    ready,
    options,
    config,
    ...(call === undefined ? {} : { call }),
    ...(paged === undefined ? {} : { paged }),
    ...(failing === undefined ? {} : { failing: { call: failing, ...(failing.operation.errors[0] === undefined ? {} : { error: failing.operation.errors[0] }) } }),
  };
}
