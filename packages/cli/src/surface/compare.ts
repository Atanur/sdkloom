// Compares two public surfaces: what only the old SDK has, what only the new one has, likely renames and parameter
// count changes. Imported by commands/compare.ts.
//
// Matching, in three passes over methods whose names are normalised (getPayment = get_payment = GetPaymentAsync):
//  1. same class and same name;
//  2. same name on a differently named class (an old `Payments.get` and a generated `Client.get`);
//  3. among what is left, the most similar names (similarity >= RENAME_THRESHOLD), best pair first, one to one.
// Overloads are merged into one entry with all their parameter counts.

import { normalizeName, similarity } from "./names.ts";
import type { Method } from "./types.ts";

export const RENAME_THRESHOLD = 0.7;

export interface Entry {
  readonly owner: string;
  readonly name: string;
  readonly params: ReadonlySet<number>;
  readonly file: string;
}

export interface Rename {
  readonly old: Entry;
  readonly new: Entry;
  readonly score: number;
}

export interface ParamDiff {
  readonly old: Entry;
  readonly new: Entry;
}

export interface Comparison {
  readonly oldCount: number;
  readonly newCount: number;
  readonly matched: number;
  /** In the old SDK, nothing similar in the new one. */
  readonly missing: readonly Entry[];
  readonly renamed: readonly Rename[];
  readonly added: readonly Entry[];
  readonly paramDiffs: readonly ParamDiff[];
}

const ownerKey = (entry: { readonly owner: string }): string => normalizeName(entry.owner);
const nameKey = (entry: { readonly name: string }): string => normalizeName(entry.name);

/** One entry per class and name; overloads add to `params`. */
export function mergeOverloads(methods: readonly Method[]): Entry[] {
  const merged = new Map<string, { owner: string; name: string; params: Set<number>; file: string }>();
  for (const method of methods) {
    const key = `${ownerKey(method)}.${nameKey(method)}`;
    const existing = merged.get(key);
    if (existing === undefined) merged.set(key, { owner: method.owner, name: method.name, params: new Set([method.params]), file: method.file });
    else existing.params.add(method.params);
  }
  return [...merged.values()];
}

function takeFirst<T>(items: T[], matches: (item: T) => boolean): T | undefined {
  const index = items.findIndex(matches);
  return index === -1 ? undefined : items.splice(index, 1)[0];
}

function sameParams(a: ReadonlySet<number>, b: ReadonlySet<number>): boolean {
  return [...a].some((count) => b.has(count));
}

export function compareSurfaces(oldMethods: readonly Method[], newMethods: readonly Method[]): Comparison {
  const oldEntries = mergeOverloads(oldMethods);
  const newEntries = mergeOverloads(newMethods);
  const unmatchedNew = [...newEntries];
  const unmatchedOld: Entry[] = [];
  const pairs: { old: Entry; new: Entry }[] = [];

  for (const entry of oldEntries) {
    const found = takeFirst(unmatchedNew, (candidate) => ownerKey(candidate) === ownerKey(entry) && nameKey(candidate) === nameKey(entry));
    if (found === undefined) unmatchedOld.push(entry);
    else pairs.push({ old: entry, new: found });
  }
  const stillMissing: Entry[] = [];
  for (const entry of unmatchedOld) {
    const found = takeFirst(unmatchedNew, (candidate) => nameKey(candidate) === nameKey(entry));
    if (found === undefined) stillMissing.push(entry);
    else pairs.push({ old: entry, new: found });
  }

  const scored = stillMissing
    .flatMap((old) => unmatchedNew.map((candidate) => ({ old, new: candidate, score: similarity(old.name, candidate.name) })))
    .filter((pair) => pair.score >= RENAME_THRESHOLD && nameKey(pair.old).length >= 3)
    .sort((a, b) => b.score - a.score);
  const renamed: Rename[] = [];
  for (const pair of scored) {
    if (renamed.some((done) => done.old === pair.old || done.new === pair.new)) continue;
    renamed.push(pair);
  }

  return {
    oldCount: oldEntries.length,
    newCount: newEntries.length,
    matched: pairs.length,
    missing: stillMissing.filter((entry) => !renamed.some((done) => done.old === entry)),
    renamed,
    added: unmatchedNew.filter((entry) => !renamed.some((done) => done.new === entry)),
    paramDiffs: pairs.filter((pair) => !sameParams(pair.old.params, pair.new.params)),
  };
}
