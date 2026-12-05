// logic(): a pure function the SDK exports, written once in the restricted subset and transpiled to every language.

import type { Fields, Infer, InferFields, Type } from "./types.ts";

export interface LogicDef {
  readonly kind: "logic";
  readonly name: string;
  /** Named inputs: required t.int(), t.number(), t.string() or t.bool(). */
  readonly input: Fields;
  /** t.int(), t.number(), t.string() or t.bool(). */
  readonly returns: Type<unknown>;
  readonly doc?: string;
  readonly fn: (...args: never[]) => unknown;
}

export interface LogicOptions<F extends Fields, R extends Type<unknown>> {
  readonly input: F;
  readonly returns: R;
  readonly doc?: string;
}

/**
 * A function SDK users call directly, e.g. `feeCents({ amountCents: 1000, country: "DE" })`. The body follows the same
 * subset as middleware (spec/subset.md) and reads its inputs as `input.<name>`; it is synchronous and has no ctx.
 */
export function logic<F extends Fields, R extends Type<unknown>>(name: string, options: LogicOptions<F, R>, fn: (input: InferFields<F>) => Infer<R>): LogicDef {
  return { kind: "logic", name, input: options.input, returns: options.returns, ...(options.doc === undefined ? {} : { doc: options.doc }), fn };
}
