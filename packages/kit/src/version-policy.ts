// Validates a kit's versions.json (docs/06-language-versions.md §8).

import { compareVersions, parseRange, parseVersion, rangesOverlap, type Interval } from "./version-range.ts";

export interface VersionLine {
  readonly range: string;
  readonly test: readonly string[];
  /** Strategies a generator reads (docs/06-language-versions.md §2), e.g. { "release": "8", "transport": "UrlConnectionTransport" }. */
  readonly strategies?: Readonly<Record<string, string>>;
  /** Kit files (paths relative to the runtime directory) left out of this line, with their tests. */
  readonly exclude?: readonly string[];
}

/** What `sdkloom doctor` says about one version, e.g. its end of life; informational, it never blocks. */
export interface VersionNote {
  readonly text: string;
  readonly source: string;
}

export interface VersionPolicy {
  readonly default: VersionLine;
  readonly variants?: Readonly<Record<string, VersionLine>>;
  readonly eol?: Readonly<Record<string, "info">>;
  readonly notes?: Readonly<Record<string, VersionNote>>;
}

const EOL_LEVELS = new Set(["info"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function contains(interval: Interval, version: string): boolean {
  const parsed = parseVersion(version);
  const aboveMin = interval.min === null || compareVersions(parsed, interval.min) >= 0;
  const belowMax = interval.max === null || compareVersions(parsed, interval.max) < 0;
  return aboveMin && belowMax;
}

function checkLine(value: unknown, path: string, issues: string[]): Interval | null {
  if (!isRecord(value) || typeof value["range"] !== "string" || !Array.isArray(value["test"])) {
    issues.push(`${path}: must be an object with range and test`);
    return null;
  }
  const range = value["range"];
  const tests: unknown[] = value["test"];
  const strategies = value["strategies"];
  if (strategies !== undefined && (!isRecord(strategies) || !Object.values(strategies).every((item) => typeof item === "string"))) {
    issues.push(`${path}.strategies: must map names to strings`);
  }
  const exclude = value["exclude"];
  if (exclude !== undefined && (!Array.isArray(exclude) || !exclude.every((item) => typeof item === "string"))) {
    issues.push(`${path}.exclude: must list file paths`);
  }

  let interval: Interval;
  try {
    interval = parseRange(range);
  } catch (error: unknown) {
    issues.push(`${path}.range: ${messageOf(error)}`);
    return null;
  }

  if (tests.length === 0 || !tests.every((version): version is string => typeof version === "string")) {
    issues.push(`${path}.test: must list at least one version`);
    return interval;
  }
  for (const version of tests) {
    try {
      if (!contains(interval, version)) issues.push(`${path}.test: ${version} is outside ${range}`);
    } catch (error: unknown) {
      issues.push(`${path}.test: ${messageOf(error)}`);
    }
  }
  return interval;
}

function checkVariants(value: unknown, defaultRange: Interval | null, issues: string[]): void {
  if (value === undefined) return;
  if (!isRecord(value)) {
    issues.push("variants: must be an object");
    return;
  }
  const seen: { readonly name: string; readonly interval: Interval }[] = [];
  for (const [name, line] of Object.entries(value)) {
    const path = `variants.${name}`;
    const interval = checkLine(line, path, issues);
    if (interval === null) continue;
    if (defaultRange !== null && rangesOverlap(interval, defaultRange)) issues.push(`${path}: overlaps default`);
    seen
      .filter((other) => rangesOverlap(interval, other.interval))
      .forEach((other) => issues.push(`${path}: overlaps variants.${other.name}`));
    seen.push({ name, interval });
  }
}

function checkEol(value: unknown, issues: string[]): void {
  if (value === undefined) return;
  if (!isRecord(value)) {
    issues.push("eol: must be an object");
    return;
  }
  Object.entries(value)
    .filter(([, level]) => typeof level !== "string" || !EOL_LEVELS.has(level))
    .forEach(([version]) => issues.push(`eol.${version}: must be "info"`));
}

function checkNotes(value: unknown, issues: string[]): void {
  if (value === undefined) return;
  if (!isRecord(value)) {
    issues.push("notes: must be an object");
    return;
  }
  for (const [version, note] of Object.entries(value)) {
    const valid = isRecord(note) && typeof note["text"] === "string" && note["text"] !== "" && typeof note["source"] === "string" && note["source"].startsWith("https://");
    if (!valid) issues.push(`notes.${version}: must have text and an https source`);
  }
}

/** Returns one message per problem; an empty list means the policy is valid. */
export function checkVersionPolicy(value: unknown): string[] {
  if (!isRecord(value)) return ["policy must be an object"];
  const issues: string[] = [];
  const defaultRange = checkLine(value["default"], "default", issues);
  checkVariants(value["variants"], defaultRange, issues);
  checkEol(value["eol"], issues);
  checkNotes(value["notes"], issues);
  return issues;
}
