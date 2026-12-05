// Renders the cross-language conformance matrix shown by `sdkloom test`.

export type Outcome = "pass" | "fail" | "n/a";

export interface MatrixInput {
  readonly cases: readonly { readonly id: string; readonly name: string }[];
  readonly languages: readonly string[];
  /** Key: "<language>:<case id>". A missing key means the case did not run for that language. */
  readonly results: ReadonlyMap<string, Outcome>;
}

const SYMBOLS: Readonly<Record<Outcome, string>> = { pass: "✓", fail: "✗", "n/a": "n/a" };
const NOT_RUN = "–";
const MIN_COLUMN = 3;
const GAP = 2;

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

export function renderMatrix(input: MatrixInput): string {
  if (input.cases.length === 0) return "0 cases\n";

  const firstWidth = Math.max(...input.cases.map((entry) => entry.id.length)) + GAP;
  const widths = input.languages.map((language) => Math.max(language.length, MIN_COLUMN) + GAP);
  const counts = { pass: 0, fail: 0, "n/a": 0, notRun: 0 };

  const header = "".padEnd(firstWidth) + input.languages.map((language, index) => language.padEnd(widths[index] ?? 0)).join("");
  const rows = input.cases.map((entry) => {
    const cells = input.languages.map((language, index) => {
      const outcome = input.results.get(`${language}:${entry.id}`);
      if (outcome === undefined) counts.notRun += 1;
      else counts[outcome] += 1;
      return (outcome === undefined ? NOT_RUN : SYMBOLS[outcome]).padEnd(widths[index] ?? 0);
    });
    return entry.id.padEnd(firstWidth) + cells.join("");
  });

  const summary = [
    plural(input.cases.length, "case"),
    `${counts.pass} passed`,
    `${counts.fail} failed`,
    `${counts["n/a"]} n/a`,
    `${counts.notRun} not run`,
  ].join(" · ");

  return `${[header, ...rows].map((line) => line.trimEnd()).join("\n")}\n${summary}\n`;
}
