// Measures the repository for the website: builds examples/payments, counts and quotes its generated code, and turns
// the saved output of a real `sdkloom test --container` and `sdkloom diff` run (site/data/*.txt) into data. The site
// (site/, an Astro project with its own dependencies) renders site/src/data/measured.json; nothing on it is typed in
// by hand.
//
//   node scripts/build-site.ts            write site/src/data/measured.json
//   node scripts/build-site.ts --check    fail if it is not what the sources give

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { run } from "../packages/cli/src/run.ts";
import { TEMPLATE_FILES } from "../packages/cli/src/templates.ts";

const ROOT = join(import.meta.dirname, "..");
const SITE = join(ROOT, "site");
const OUT = join(SITE, "src", "data", "measured.json");
const PAYMENTS = join(ROOT, "examples", "payments");
const GENERATED = join(PAYMENTS, "generated");

const LANGUAGES = [
  { key: "typescript", file: "typescript/src/client.ts", signature: /^\s*async getPayment\(/ },
  { key: "python", file: "python/payments/client.py", signature: /^\s*def get_payment\(self, id: str, \*, options: Optional\[CallOptions\] = None\) -> Payment:/ },
  { key: "java", file: "java/src/main/java/com/example/payments/PaymentsClient.java", signature: /^\s*public Payment getPayment\(String id\)/ },
  { key: "go", file: "go/client.go", signature: /^func \(c \*Client\) GetPayment\(/ },
  { key: "rust", file: "rust/src/client.rs", signature: /^\s*pub fn get_payment\(&self, id: &str\)/ },
  { key: "csharp", file: "csharp/Client.cs", signature: /^\s*public async Task<Payment> GetPaymentAsync\(string id, CancellationToken/ },
] as const;

const KITS = join(ROOT, "kits");
const FEATURE_MAP = join(ROOT, "skills", "migrate-to-sdkloom", "references", "feature-map.md");
const KIT_LANGUAGES = ["typescript", "python", "java", "go", "rust", "csharp"] as const;

const SOURCE_EXTENSIONS = [".ts", ".py", ".java", ".go", ".rs", ".cs"];

function lineCount(path: string): number {
  const text = readFileSync(path, "utf8");
  return text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
}

function sourceLines(dir: string): number {
  let total = 0;
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) total += sourceLines(path);
    else if (SOURCE_EXTENSIONS.some((extension) => entry.endsWith(extension))) total += lineCount(path);
  }
  return total;
}

function dedent(lines: readonly string[]): string {
  const indents = lines.filter((line) => line.trim() !== "").map((line) => line.length - line.trimStart().length);
  const cut = Math.min(...indents);
  return lines.map((line) => line.slice(cut)).join("\n");
}

/** The method whose first line matches `signature`, with the doc comment above it. */
export function methodWithDoc(text: string, signature: RegExp): string {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => signature.test(line));
  if (start < 0) throw new Error(`no line matches ${signature}`);
  let first = start;
  while (first > 0 && /^\s*(\/\/|\/\*\*|\*|\*\/)/.test(lines[first - 1] ?? "")) first -= 1;
  let last = start;
  const opening = lines[start] ?? "";
  if (opening.trimEnd().endsWith(":")) {
    // Python: the body ends at its return statement.
    while (last < lines.length - 1 && !/^\s*return\b/.test(lines[last] ?? "")) last += 1;
  } else if (!opening.trimEnd().endsWith(";")) {
    let depth = 0;
    for (let index = start; index < lines.length; index += 1) {
      for (const char of lines[index] ?? "") depth += char === "{" ? 1 : char === "}" ? -1 : 0;
      last = index;
      if (depth === 0 && index > start) break;
    }
  }
  return dedent(lines.slice(first, last + 1));
}

/** The statement starting at the line that matches `start`, up to the line where its brackets close. */
export function statement(text: string, start: RegExp): string {
  const lines = text.split("\n");
  const first = lines.findIndex((line) => start.test(line));
  if (first < 0) throw new Error(`no line matches ${start}`);
  let depth = 0;
  for (let index = first; index < lines.length; index += 1) {
    for (const char of lines[index] ?? "") depth += "({[".includes(char) ? 1 : ")}]".includes(char) ? -1 : 0;
    if (depth === 0) return lines.slice(first, index + 1).join("\n");
  }
  throw new Error(`the statement at ${start} does not end`);
}

function definitionExcerpt(): string {
  const source = readFileSync(join(PAYMENTS, "sdk", "index.ts"), "utf8");
  const operations = (source.match(/^ {4}\w+: (get|post|put|patch|del)\(/gm) ?? []).length;
  return [
    'import { get, middleware, model, sdk, t } from "@sdkloom/core";',
    "",
    statement(source, /^const Payment = model\(/),
    "",
    statement(source, /^const bearer = middleware\(/),
    "",
    'export default sdk("Payments", {',
    '  servers: { production: "https://api.payments.example.com/v1", sandbox: "…" },',
    "  use: [timing, bearer, retry],",
    "  operations: {",
    statement(source, /^ {4}getPayment: get\(/),
    `    // … ${operations - 1} more operations, webhooks and logic functions`,
    "  },",
    "});",
  ].join("\n");
}

export interface Matrix {
  readonly columns: readonly string[];
  readonly rows: readonly { readonly name: string; readonly cells: readonly string[] }[];
  readonly summary: string;
}

/** The first result table in `sdkloom test` output: a header of runtime columns, a row per case, a summary line. */
export function parseMatrix(text: string): Matrix {
  const lines = text.split("\n").filter((line) => !line.startsWith("#"));
  const header = lines.findIndex((line) => /\w+@[\w.]+\s{2,}\w+@/.test(line));
  if (header < 0) throw new Error("no matrix header");
  const columns = (lines[header] ?? "").trim().split(/\s{2,}/);
  const rows: { name: string; cells: string[] }[] = [];
  let summary = "";
  for (const line of lines.slice(header + 1)) {
    if (/cases · /.test(line)) {
      summary = line.trim();
      break;
    }
    const parts = line.trim().split(/\s{2,}/);
    if (parts.length === columns.length + 1) rows.push({ name: parts[0] ?? "", cells: parts.slice(1) });
  }
  return { columns, rows, summary };
}

/** The numbers of a `27 cases · 486 passed · 0 failed · 0 n/a · 0 not run` line, so a page can word the line in its own language. */
export interface Counts {
  readonly cases: number;
  readonly passed: number;
  readonly failed: number;
  readonly na: number;
  readonly notRun: number;
}

export function parseCounts(line: string): Counts {
  const match = line.match(/^(\d+) cases · (\d+) passed · (\d+) failed · (\d+) n\/a · (\d+) not run$/);
  if (match === null) throw new Error(`not a result summary line: ${JSON.stringify(line)}`);
  const [cases, passed, failed, na, notRun] = match.slice(1).map(Number) as [number, number, number, number, number];
  return { cases, passed, failed, na, notRun };
}

/**
 * `API coverage: 15/16 operations, 5/5 error statuses, 2/2 error bodies` (or the older `…, 5/5 declared errors`) as numbers;
 * undefined for a line in another shape. `errors` is the error statuses.
 */
export function parseCoverage(line: string): { readonly operations: readonly [number, number]; readonly errors: readonly [number, number] } | undefined {
  const match = line.match(/^API coverage: (\d+)\/(\d+) operations, (\d+)\/(\d+) (?:declared errors|error statuses(?:, \d+\/\d+ error bodies)?)$/);
  if (match === null) return undefined;
  const [a, b, c, d] = match.slice(1).map(Number) as [number, number, number, number];
  return { operations: [a, b], errors: [c, d] };
}

export interface DiffChange {
  readonly rule: string;
  /** The dotted path the change is at, e.g. types.Pet.tag. */
  readonly path: string;
  readonly message: string;
  readonly levels: Readonly<Record<string, string>>;
}

/** `sdkloom diff` lines: `  RULE  path: message [typescript minor, …]`, then the verdict. */
export interface DiffRelease {
  readonly bump: string;
  readonly from: string;
  readonly to: string;
}

export function parseDiff(text: string): { readonly changes: readonly DiffChange[]; readonly verdict: string; readonly release: DiffRelease } {
  const changes: DiffChange[] = [];
  let verdict = "";
  for (const line of text.split("\n")) {
    const change = line.match(/^\s+([A-Z-]+)\s+([\w.]+): (.+) \[(.+)\]$/);
    if (change !== null) {
      const levels = Object.fromEntries((change[4] ?? "").split(", ").map((part) => part.split(" ") as [string, string]));
      changes.push({ rule: change[1] ?? "", path: change[2] ?? "", message: change[3] ?? "", levels });
    } else if (line.startsWith("needs ")) {
      verdict = line.trim();
    }
  }
  if (changes.length === 0) throw new Error("no changes in the diff example");
  const release = verdict.match(/^needs an? (\w+) release \(.*\): (\S+) → (\S+)$/);
  if (release === null) throw new Error(`cannot read the diff verdict: ${JSON.stringify(verdict)}`);
  return { changes, verdict, release: { bump: release[1] ?? "", from: release[2] ?? "", to: release[3] ?? "" } };
}

interface KitVersions {
  readonly default: { readonly range: string; readonly test: readonly string[] };
  readonly variants?: Readonly<Record<string, { readonly range: string; readonly test: readonly string[] }>>;
  readonly notes?: Readonly<Record<string, { readonly text: string; readonly source: string }>>;
}

/** Per language: the supported range, the versions tested, opt-in variants and the end-of-life notes, from kits/<language>/versions.json. */
export function compatibility(): Record<string, unknown> {
  return Object.fromEntries(
    KIT_LANGUAGES.map((language) => {
      const kit = JSON.parse(readFileSync(join(KITS, language, "versions.json"), "utf8")) as KitVersions;
      return [
        language,
        {
          range: kit.default.range,
          tested: kit.default.test,
          variants: Object.entries(kit.variants ?? {}).map(([name, variant]) => ({ name, range: variant.range, tested: variant.test })),
          notes: Object.entries(kit.notes ?? {}).map(([version, note]) => ({ version, text: note.text, source: note.source })),
        },
      ];
    }),
  );
}

/** The bullets under "Not available yet" in the migration feature map, each joined onto one line. */
export function notAvailableYet(text: string): string[] {
  const section = text.split(/^## Not available yet.*$/m)[1] ?? "";
  const items: string[] = [];
  for (const line of section.split("\n")) {
    if (/^## /.test(line)) break;
    if (line.startsWith("- ")) items.push(line.slice(2).trim());
    else if (/^\s+\S/.test(line) && items.length > 0) items[items.length - 1] += ` ${line.trim()}`;
  }
  if (items.length === 0) throw new Error("no 'Not available yet' bullets in the feature map");
  return items;
}

/** SDKLOOM_VERSION from the CLI source. */
export function sdkloomVersion(): string {
  const match = readFileSync(join(ROOT, "packages", "cli", "src", "kits.ts"), "utf8").match(/export const SDKLOOM_VERSION = "([^"]+)"/);
  if (match?.[1] === undefined) throw new Error("SDKLOOM_VERSION not found in packages/cli/src/kits.ts");
  return match[1];
}

export async function measure(): Promise<string> {
  const quiet = { cwd: PAYMENTS, out: () => {}, err: (line: string) => console.error(line) };
  if ((await run(["build"], quiet)) !== 0) throw new Error("examples/payments did not build");

  const lines = Object.fromEntries(LANGUAGES.map((language) => [language.key, sourceLines(join(GENERATED, language.key))]));
  const definitionLines = ["index.ts", "logic.ts"].map((file) => lineCount(join(PAYMENTS, "sdk", file))).reduce((a, b) => a + b, 0);
  const generatedLines = Object.values(lines).reduce((a, b) => a + b, 0);
  const matrixText = readFileSync(join(SITE, "data", "payments-matrix.txt"), "utf8");
  const matrix = parseMatrix(matrixText);
  const rest = matrixText.split("\n").filter((line) => !line.startsWith("#"));
  const scenarioFiles = readdirSync(join(PAYMENTS, "scenarios")).filter((file) => file.endsWith(".json"));

  const data = {
    measuredOn: matrixText.match(/(\d{4}-\d{2}-\d{2})/)?.[1] ?? "",
    definitionLines,
    testLines: lineCount(join(PAYMENTS, "tests", "payments.test.ts")),
    generatedLines,
    ratio: Math.round(generatedLines / definitionLines),
    scenarios: scenarioFiles.length,
    columns: matrix.columns.length,
    /** Runtime versions; the other columns run the same runtimes through an opt-in async client ("python@3.8+async"). */
    runtimes: matrix.columns.filter((column) => !column.includes("+")).length,
    checks: Number(matrix.summary.match(/(\d+) passed/)?.[1] ?? "0"),
    lines,
    code: {
      definition: definitionExcerpt(),
      scenario: readFileSync(join(PAYMENTS, "scenarios", "0002-payment-not-found.json"), "utf8").trimEnd(),
      ...Object.fromEntries(LANGUAGES.map((language) => [language.key, methodWithDoc(readFileSync(join(GENERATED, language.file), "utf8"), language.signature)])),
    },
    matrix: {
      ...matrix,
      roundTrip: rest.filter((line) => /cases · /.test(line))[1]?.trim() ?? "",
      coverage: rest.find((line) => line.startsWith("API coverage"))?.trim() ?? "",
      /** The same lines as numbers, for pages that word them in their own language. */
      counts: parseCounts(matrix.summary),
      roundTripCounts: parseCounts(rest.filter((line) => /cases · /.test(line))[1]?.trim() ?? ""),
      coverageCounts: parseCoverage(rest.find((line) => line.startsWith("API coverage"))?.trim() ?? "") ?? null,
    },
    diff: parseDiff(readFileSync(join(SITE, "data", "diff-example.txt"), "utf8")),
    sdkloomVersion: sdkloomVersion(),
    compatibility: compatibility(),
    notAvailableYet: notAvailableYet(readFileSync(FEATURE_MAP, "utf8")),
    /** What `sdkloom init` writes. */
    starter: Object.fromEntries(TEMPLATE_FILES.filter(([path]) => path === "sdkloom.config.ts" || path === "sdk/index.ts" || path.startsWith("scenarios/"))),
  };
  return `${JSON.stringify(data, null, 2)}\n`;
}

if (import.meta.main) {
  const json = await measure();
  if (process.argv.includes("--check")) {
    if (!existsSync(OUT) || readFileSync(OUT, "utf8") !== json) {
      console.error("site/src/data/measured.json is out of date: run node scripts/build-site.ts");
      process.exitCode = 1;
    }
  } else {
    mkdirSync(dirname(OUT), { recursive: true });
    writeFileSync(OUT, json);
    console.log("wrote site/src/data/measured.json");
  }
}
