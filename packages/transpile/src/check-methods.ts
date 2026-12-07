// The string and list methods of the subset (SL-T014 to SL-T016): what each takes and gives, and the receivers it accepts.

import type { Base, Builtin, Type } from "./check.ts";

const t = (base: Base, nullable = false): Type => ({ base, nullable });
const stringList: Type = { base: "list", nullable: false, element: "string" };

/** What a call needs: positions are argument indexes. `literals` take a non-empty string literal, `noDollar` one without `$`. */
export interface MethodSpec {
  readonly id: Builtin;
  readonly returns: (receiver: Type) => Type;
  readonly arity: readonly number[];
  readonly args: readonly (Base | "number" | "int" | "any")[];
  readonly literals?: readonly number[];
  readonly noDollar?: number;
}

const fixed = (type: Type): ((receiver: Type) => Type) => () => type;

export const STRING_METHODS: Readonly<Record<string, MethodSpec>> = {
  split: { id: "string.split", returns: fixed(stringList), arity: [1], args: ["string"], literals: [0] },
  startsWith: { id: "string.startsWith", returns: fixed(t("boolean")), arity: [1], args: ["string"] },
  endsWith: { id: "string.endsWith", returns: fixed(t("boolean")), arity: [1], args: ["string"] },
  includes: { id: "string.includes", returns: fixed(t("boolean")), arity: [1], args: ["string"] },
  indexOf: { id: "string.indexOf", returns: fixed(t("int")), arity: [1], args: ["string"] },
  slice: { id: "string.slice", returns: fixed(t("string")), arity: [1, 2], args: ["int", "int"] },
  toLowerCase: { id: "string.toLowerCase", returns: fixed(t("string")), arity: [0], args: [] },
  toUpperCase: { id: "string.toUpperCase", returns: fixed(t("string")), arity: [0], args: [] },
  trim: { id: "string.trim", returns: fixed(t("string")), arity: [0], args: [] },
  replace: { id: "string.replace", returns: fixed(t("string")), arity: [2], args: ["string", "string"], literals: [0, 1], noDollar: 1 },
  replaceAll: { id: "string.replaceAll", returns: fixed(t("string")), arity: [2], args: ["string", "string"], literals: [0, 1], noDollar: 1 },
};

export const LIST_METHODS: Readonly<Record<string, MethodSpec>> = {
  join: { id: "list.join", returns: fixed(t("string")), arity: [1], args: ["string"] },
  toSorted: { id: "list.toSorted", returns: (receiver) => receiver, arity: [0, 1], args: [] },
};

export const STRING_METHOD_NAMES = Object.keys(STRING_METHODS).join(", ");
export const LIST_METHOD_NAMES = `${Object.keys(LIST_METHODS).join(", ")}, length`;

/** A reason the receiver list does not fit the method, or undefined. */
export function listProblem(id: Builtin, receiver: Type, args: number): string | undefined {
  const needsStrings = id === "list.join" || (id === "list.toSorted" && args === 0);
  if (!needsStrings || receiver.element === "string") return undefined;
  return id === "list.join"
    ? "join needs an array of strings, such as the result of split or an array literal of strings; write String(item) for other values"
    : "toSorted() sorts an array of strings; for numbers write toSorted((a, b) => a - b) or toSorted((a, b) => b - a)";
}
