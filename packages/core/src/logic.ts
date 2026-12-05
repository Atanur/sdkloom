// logic(): a pure function the SDK exports, written once in the restricted subset and transpiled to every language.

import type { Fields, Infer, InferFields, Type } from "./types.ts";

export interface LogicInfo {
  readonly kind: "logic";
  readonly name: string;
  /** Named inputs: required t.int(), t.number(), t.string() or t.bool(). */
  readonly input: Fields;
  /** t.int(), t.number(), t.string() or t.bool(). */
  readonly returns: Type<unknown>;
  readonly doc?: string;
  readonly fn: (...args: never[]) => unknown;
}

/** A logic function: callable like the function it declares (from middleware and other logic too), and its definition. */
export type LogicDef<I = never, R = unknown> = LogicInfo & ((input: I) => R);

export interface LogicOptions<F extends Fields, R extends Type<unknown>> {
  readonly input: F;
  readonly returns: R;
  readonly doc?: string;
}

/**
 * A function SDK users call directly, e.g. `feeCents({ amountCents: 1000, country: "DE" })`. The body follows the same
 * subset as middleware (spec/subset.md) and reads its inputs as `input.<name>`; it is synchronous and has no ctx.
 * Middleware and other logic functions of the project may call it the same way.
 */
export function logic<F extends Fields, R extends Type<unknown>>(name: string, options: LogicOptions<F, R>, fn: (input: InferFields<F>) => Infer<R>): LogicDef<InferFields<F>, Infer<R>> {
  const call = (input: InferFields<F>): Infer<R> => fn(input);
  const info: Omit<LogicInfo, "name"> = { kind: "logic", input: options.input, returns: options.returns, ...(options.doc === undefined ? {} : { doc: options.doc }), fn };
  // A function's name is read-only to assignment but can be defined.
  Object.defineProperty(call, "name", { value: name });
  return Object.assign(call, info) as LogicDef<InferFields<F>, Infer<R>>;
}
