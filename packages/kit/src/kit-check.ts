// Validates parsed kit blocks against the rules in docs/07-language-kits.md.

import type { Block } from "./block-parser.ts";
import { findGaps, formatInterval, parseRange, rangesOverlap, type Interval } from "./version-range.ts";

export interface KitManifest {
  readonly name: string;
  readonly language: string;
  readonly version: string;
  /** Version range of the language this kit supports, e.g. ">=2.7". */
  readonly supports: string;
}

export interface CheckOptions {
  /** Allowed source locations: a domain ("docs.python.org") or a domain with a path prefix ("rfc-editor.org/rfc"). */
  readonly allowedSources: readonly string[];
  /** Tells whether a `@tests` reference points to an existing test. */
  readonly testExists: (ref: string) => boolean;
  /** Block ids every kit of this language must provide. */
  readonly requiredIds?: readonly string[];
  /** File name used in issues about the manifest itself. */
  readonly manifestFile?: string;
}

export type IssueCode =
  | "KIT001" // missing required field
  | "KIT002" // invalid @versions range
  | "KIT003" // source outside the allowed list
  | "KIT004" // source without a quote
  | "KIT005" // quote pointing to an unknown source
  | "KIT006" // invalid @retrieved date
  | "KIT007" // @tests reference not found
  | "KIT008" // overlapping ranges for one id
  | "KIT009" // supported versions not covered by any block
  | "KIT010" // required id missing
  | "KIT011" // duplicated source index
  | "KIT012" // source is not an https URL
  | "KIT013"; // invalid supported range in the manifest

export interface Issue {
  readonly code: IssueCode;
  readonly file: string;
  readonly line: number;
  readonly message: string;
}

const DEFAULT_MANIFEST_FILE = "kit.json";
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

type IssueSink = (code: IssueCode, message: string) => void;

function isRealDate(text: string): boolean {
  const match = ISO_DATE.exec(text);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function isAllowedSource(url: URL, allowed: readonly string[]): boolean {
  return allowed.some((entry) => {
    const slash = entry.indexOf("/");
    const host = slash === -1 ? entry : entry.slice(0, slash);
    const pathPrefix = slash === -1 ? "" : entry.slice(slash);
    const hostMatches = url.hostname === host || url.hostname.endsWith(`.${host}`);
    const pathMatches = pathPrefix === "" || url.pathname === pathPrefix || url.pathname.startsWith(`${pathPrefix}/`);
    return hostMatches && pathMatches;
  });
}

function checkRequiredFields(block: Block, report: IssueSink): void {
  const missing = [
    ...(block.summary === undefined ? ["@summary"] : []),
    ...(block.versions === undefined ? ["@versions"] : []),
    ...(block.sources.length === 0 ? ["@source"] : []),
    ...(block.retrieved === undefined ? ["@retrieved"] : []),
    ...(block.tests.length === 0 ? ["@tests"] : []),
    ...(block.requirements.length === 0 ? ["@requirement"] : []),
  ];
  missing.forEach((field) => report("KIT001", `missing ${field}`));
}

function checkSources(block: Block, options: CheckOptions, report: IssueSink): void {
  const seen = new Set<number>();
  for (const source of block.sources) {
    if (seen.has(source.index)) report("KIT011", `source [${source.index}] is defined more than once`);
    seen.add(source.index);

    if (!URL.canParse(source.url) || new URL(source.url).protocol !== "https:") {
      report("KIT012", `source [${source.index}] must be an https URL: ${source.url}`);
    } else if (!isAllowedSource(new URL(source.url), options.allowedSources)) {
      report("KIT003", `source [${source.index}] is not an allowed primary source: ${source.url}`);
    }
  }

  const quoted = new Set(block.quotes.map((quote) => quote.index));
  [...seen].filter((index) => !quoted.has(index)).forEach((index) => report("KIT004", `source [${index}] has no @quote`));
  block.quotes
    .filter((quote) => !seen.has(quote.index))
    .forEach((quote) => report("KIT005", `quote [${quote.index}] points to no @source`));
}

function checkBlock(block: Block, options: CheckOptions, report: IssueSink): Interval | null {
  checkRequiredFields(block, report);
  checkSources(block, options, report);

  if (block.retrieved !== undefined && !isRealDate(block.retrieved)) {
    report("KIT006", `@retrieved must be a real date in YYYY-MM-DD form: ${block.retrieved}`);
  }
  block.tests
    .filter((ref) => !options.testExists(ref))
    .forEach((ref) => report("KIT007", `test not found: ${ref}`));

  if (block.versions === undefined) return null;
  try {
    return parseRange(block.versions);
  } catch (error: unknown) {
    report("KIT002", `invalid @versions "${block.versions}": ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

interface RangedBlock {
  readonly block: Block;
  readonly range: Interval | null;
}

function groupById(entries: readonly RangedBlock[]): Map<string, RangedBlock[]> {
  const groups = new Map<string, RangedBlock[]>();
  for (const entry of entries) {
    groups.set(entry.block.id, [...(groups.get(entry.block.id) ?? []), entry]);
  }
  return groups;
}

function checkCoverage(id: string, group: readonly RangedBlock[], supported: Interval, push: (issue: Issue) => void): void {
  const ranged = group.filter((entry): entry is RangedBlock & { range: Interval } => entry.range !== null);

  ranged.forEach((later, laterIndex) => {
    ranged.slice(0, laterIndex).forEach((earlier) => {
      if (rangesOverlap(earlier.range, later.range)) {
        push({
          code: "KIT008",
          file: later.block.file,
          line: later.block.line,
          message: `${id}: ${earlier.block.versions ?? ""} overlaps ${later.block.versions ?? ""}`,
        });
      }
    });
  });

  const first = group[0];
  if (first === undefined) return;
  findGaps(
    ranged.map((entry) => entry.range),
    supported,
  ).forEach((gap) => {
    push({ code: "KIT009", file: first.block.file, line: first.block.line, message: `${id}: no block covers ${formatInterval(gap)}` });
  });
}

function byLocation(a: Issue, b: Issue): number {
  if (a.file !== b.file) return a.file < b.file ? -1 : 1;
  if (a.line !== b.line) return a.line - b.line;
  if (a.code !== b.code) return a.code < b.code ? -1 : 1;
  return 0;
}

/** Validates a kit's blocks. Issues come back sorted by file, line and code. */
export function checkKit(manifest: KitManifest, blocks: readonly Block[], options: CheckOptions): Issue[] {
  const manifestFile = options.manifestFile ?? DEFAULT_MANIFEST_FILE;
  const issues: Issue[] = [];
  const push = (issue: Issue): void => {
    issues.push(issue);
  };

  const ranged = blocks.map((block) => ({
    block,
    range: checkBlock(block, options, (code, message) =>
      push({ code, file: block.file, line: block.line, message: `${block.id}: ${message}` }),
    ),
  }));

  let supported: Interval | null = null;
  try {
    supported = parseRange(manifest.supports);
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    push({ code: "KIT013", file: manifestFile, line: 1, message: `invalid "supports" range "${manifest.supports}": ${reason}` });
  }

  const groups = groupById(ranged);
  if (supported !== null) {
    const range = supported;
    groups.forEach((group, id) => checkCoverage(id, group, range, push));
  }

  (options.requiredIds ?? [])
    .filter((id) => !groups.has(id))
    .forEach((id) => push({ code: "KIT010", file: manifestFile, line: 1, message: `required block ${id} is missing` }));

  return [...issues].sort(byLocation);
}
