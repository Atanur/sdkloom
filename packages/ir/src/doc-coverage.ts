// Documentation coverage of an SDK's public surface, read from the IR: which operations, models, model fields, errors,
// logic functions and webhooks carry a doc comment. Every generator writes these docs into its own language, so one
// count from the IR is the coverage of every target; `sdkloom docs coverage` adds what is per language (README, examples).

import type { Ir, TypeNode } from "./ir.ts";

export type DocItemKind = "operation" | "model" | "field" | "error" | "logic" | "webhook";

export const DOC_ITEM_KINDS: readonly DocItemKind[] = ["operation", "model", "field", "error", "logic", "webhook"];

/** One public item and whether it is documented. */
export interface DocItem {
  readonly kind: DocItemKind;
  /** "createCharge", "Charge", "Charge.amount", "NotFound", "feeCents", "chargeSucceeded". */
  readonly name: string;
  readonly documented: boolean;
}

export interface DocCount {
  readonly total: number;
  readonly documented: number;
}

export interface DocCoverage {
  /** Every public item, grouped by kind in DOC_ITEM_KINDS order, by name within a kind. */
  readonly items: readonly DocItem[];
  readonly byKind: Readonly<Record<DocItemKind, DocCount>>;
  readonly total: number;
  readonly documented: number;
  /** Whole percent, rounded down; 100 when there is nothing to document. */
  readonly percent: number;
}

/** What a package is for: an API client, pure functions with no HTTP operations, or models alone. */
export type PackageKind = "api" | "logic-only" | "models-only";

const hasText = (text: string | undefined): boolean => text !== undefined && text.trim() !== "";

const byName = (a: DocItem, b: DocItem): number => (a.name === b.name ? 0 : a.name < b.name ? -1 : 1);

/** Whole percent of `documented` in `total`, rounded down; an empty surface is fully documented. */
export function percentOf(count: DocCount): number {
  return count.total === 0 ? 100 : Math.floor((count.documented * 100) / count.total);
}

/** Errors once per name: documented when any operation gives it a body model that has a doc comment. */
function errorItems(ir: Ir): DocItem[] {
  const docs = new Map(ir.types.map((type) => [type.name, type.doc]));
  const documentedBody = (type: TypeNode | undefined): boolean => type?.kind === "ref" && hasText(docs.get(type.name));
  const seen = new Map<string, boolean>();
  ir.operations.forEach((operation) =>
    operation.errors.forEach((error) => seen.set(error.name, (seen.get(error.name) ?? false) || documentedBody(error.type))),
  );
  return [...seen.entries()].map(([name, documented]) => ({ kind: "error", name, documented }));
}

/** Every public item of the IR with whether it has a doc comment. */
export function docItems(ir: Ir): DocItem[] {
  const operations = ir.operations.map((operation): DocItem => ({ kind: "operation", name: operation.name, documented: hasText(operation.doc) }));
  const models = ir.types.map((type): DocItem => ({ kind: "model", name: type.name, documented: hasText(type.doc) }));
  const fields = ir.types.flatMap((type) =>
    type.type.kind === "object" ? type.type.fields.map((field): DocItem => ({ kind: "field", name: `${type.name}.${field.name}`, documented: hasText(field.doc) })) : [],
  );
  const logic = (ir.logic ?? []).map((fn): DocItem => ({ kind: "logic", name: fn.name, documented: hasText(fn.doc) }));
  const webhooks = (ir.webhooks ?? []).map((hook): DocItem => ({ kind: "webhook", name: hook.name, documented: hasText(hook.doc) }));
  const all = [...operations, ...models, ...fields, ...errorItems(ir), ...logic, ...webhooks];
  return DOC_ITEM_KINDS.flatMap((kind) => all.filter((item) => item.kind === kind).sort(byName));
}

/** Documentation coverage of the IR's public surface, per kind and in total. */
export function docCoverage(ir: Ir): DocCoverage {
  const items = docItems(ir);
  const countOf = (subset: readonly DocItem[]): DocCount => ({ total: subset.length, documented: subset.filter((item) => item.documented).length });
  const byKind = Object.fromEntries(DOC_ITEM_KINDS.map((kind) => [kind, countOf(items.filter((item) => item.kind === kind))])) as Record<DocItemKind, DocCount>;
  const total = countOf(items);
  return { items, byKind, total: total.total, documented: total.documented, percent: percentOf(total) };
}

/** An SDK with operations is an API client; without any it is a logic package (pure functions) or a models package. */
export function packageKind(ir: Ir): PackageKind {
  if (ir.operations.length > 0) return "api";
  return (ir.logic ?? []).length > 0 ? "logic-only" : "models-only";
}
