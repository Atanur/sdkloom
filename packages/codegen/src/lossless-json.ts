// JSON that keeps every digit of an integer: an integer beyond 2^53 reads as a bigint instead of a rounded number, and a
// bigint is written as the JSON number of its digits. Safe integers stay numbers, so the same value has one type.
// sdkloom runs on Node.js 24, whose JSON.parse hands a reviver the source text of a number and which has JSON.rawJSON.

const INTEGER = /^-?\d+$/;

/** The third argument of a JSON.parse reviver (Node.js 24): the source text of a primitive value. */
interface ReviverContext {
  readonly source?: string;
}

/** JSON.parse where an integer outside the safe range (beyond +-2^53) becomes a bigint with all its digits. */
export function parseLossless(text: string): unknown {
  const reviver = (_key: string, value: unknown, context: ReviverContext): unknown =>
    typeof value === "number" && context.source !== undefined && INTEGER.test(context.source) && !Number.isSafeInteger(value) ? BigInt(context.source) : value;
  return JSON.parse(text, reviver as unknown as (key: string, value: unknown) => unknown);
}

/** JSON.stringify where a bigint is written as a JSON number with all its digits instead of throwing. */
export function stringifyLossless(value: unknown, space?: number): string {
  return JSON.stringify(value, (_key: string, item: unknown) => (typeof item === "bigint" ? JSON.rawJSON(String(item)) : item), space);
}
