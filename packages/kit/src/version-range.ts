/** A version as numeric segments: "3.4.3" → [3, 4, 3]. */
export type Version = readonly number[];

/** Half-open interval [min, max). `null` means unbounded on that side. */
export interface Interval {
  readonly min: Version | null;
  readonly max: Version | null;
}

interface Bound {
  readonly side: "min" | "max";
  readonly version: Version;
}

const SEGMENT = /^\d+$/;
const EVERY_VERSION = "*";

export function parseVersion(text: string): Version {
  const segments = text.split(".");
  if (text === "" || !segments.every((segment) => SEGMENT.test(segment))) {
    throw new Error(`invalid version "${text}"`);
  }
  return segments.map(Number);
}

/** Compares two versions; missing trailing segments count as zero (3 == 3.0.0). */
export function compareVersions(a: Version, b: Version): number {
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  return 0;
}

/** "8" → 9, "2.7" → 2.8: the first version after a release line. */
function nextRelease(version: Version): Version {
  const last = version.length - 1;
  return version.map((segment, index) => (index === last ? segment + 1 : segment));
}

function parseToken(token: string): readonly Bound[] {
  if (token.startsWith(">=")) {
    return [{ side: "min", version: parseVersion(token.slice(2)) }];
  }
  if (token.startsWith("<") && !token.startsWith("<=")) {
    return [{ side: "max", version: parseVersion(token.slice(1)) }];
  }
  if (/^\d/.test(token)) {
    const version = parseVersion(token);
    return [
      { side: "min", version },
      { side: "max", version: nextRelease(version) },
    ];
  }
  throw new Error(`unsupported range token "${token}" (use ">=X", "<X", "X" or "*")`);
}

/**
 * Parses a version range. Supported forms:
 * `>=X`, `<X`, `>=X <Y`, a bare release line `X` (means `>=X <next(X)`), and `*`.
 */
export function parseRange(text: string): Interval {
  const tokens = text.trim().split(/\s+/).filter((token) => token !== "");
  if (tokens.length === 0) throw new Error("empty version range");
  if (tokens.length === 1 && tokens[0] === EVERY_VERSION) return { min: null, max: null };

  const bounds = tokens.flatMap(parseToken);
  const mins = bounds.filter((bound) => bound.side === "min");
  const maxes = bounds.filter((bound) => bound.side === "max");
  if (mins.length > 1) throw new Error(`"${text}" has more than one lower bound`);
  if (maxes.length > 1) throw new Error(`"${text}" has more than one upper bound`);

  const interval: Interval = { min: mins[0]?.version ?? null, max: maxes[0]?.version ?? null };
  if (!isBelow(interval.min, interval.max)) throw new Error(`"${text}" is an empty interval`);
  return interval;
}

/** True when a lower bound sits strictly below an upper bound (null = unbounded). */
function isBelow(min: Version | null, max: Version | null): boolean {
  if (min === null || max === null) return true;
  return compareVersions(min, max) < 0;
}

export function rangesOverlap(a: Interval, b: Interval): boolean {
  return isBelow(a.min, b.max) && isBelow(b.min, a.max);
}

function compareByMin(a: Interval, b: Interval): number {
  if (a.min === null) return b.min === null ? 0 : -1;
  if (b.min === null) return 1;
  return compareVersions(a.min, b.min);
}

function lowerUpper(a: Version, b: Version | null): Version {
  return b !== null && compareVersions(b, a) < 0 ? b : a;
}

/** Returns the parts of `within` that none of `ranges` cover, in ascending order. */
export function findGaps(ranges: readonly Interval[], within: Interval): Interval[] {
  const sorted = [...ranges].sort(compareByMin);
  const gaps: Interval[] = [];
  let cursor = within.min;
  let coveredToEnd = false;

  for (const range of sorted) {
    if (range.min !== null && (cursor === null || compareVersions(cursor, range.min) < 0)) {
      const end = lowerUpper(range.min, within.max);
      if (isBelow(cursor, end)) gaps.push({ min: cursor, max: end });
    }
    if (range.max === null) {
      coveredToEnd = true;
      break;
    }
    if (cursor === null || compareVersions(range.max, cursor) > 0) cursor = range.max;
  }

  if (!coveredToEnd && isBelow(cursor, within.max)) gaps.push({ min: cursor, max: within.max });
  return gaps;
}

export function formatVersion(version: Version): string {
  return version.join(".");
}

export function formatInterval(interval: Interval): string {
  const parts = [
    ...(interval.min === null ? [] : [`>=${formatVersion(interval.min)}`]),
    ...(interval.max === null ? [] : [`<${formatVersion(interval.max)}`]),
  ];
  return parts.length === 0 ? EVERY_VERSION : parts.join(" ");
}
