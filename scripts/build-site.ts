// Builds site/index.html from site/template.html. Every number and code sample on the page is read from the repository
// when this runs: the payments example is built, its generated code measured and quoted, and the saved outputs of a
// real `sdkloom test --container` and `sdkloom diff` run (site/data/*.txt) are turned into tables.
//
//   node scripts/build-site.ts            write site/index.html
//   node scripts/build-site.ts --check    fail if site/index.html is not what the sources give

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../packages/cli/src/run.ts";

const ROOT = join(import.meta.dirname, "..");
const SITE = join(ROOT, "site");
const PAYMENTS = join(ROOT, "examples", "payments");
const GENERATED = join(PAYMENTS, "generated");

const LANGUAGES = [
  { key: "typescript", name: "TypeScript", color: "var(--ts)", file: "typescript/src/client.ts", signature: /^\s*async getPayment\(/ },
  { key: "python", name: "Python", color: "var(--py)", file: "python/payments/client.py", signature: /^\s*def get_payment\(self, id: str, \*, options: Optional\[CallOptions\] = None\) -> Payment:/ },
  { key: "java", name: "Java", color: "var(--java)", file: "java/src/main/java/com/example/payments/PaymentsClient.java", signature: /^\s*public Payment getPayment\(String id\)/ },
  { key: "go", name: "Go", color: "var(--go)", file: "go/client.go", signature: /^func \(c \*Client\) GetPayment\(/ },
  { key: "rust", name: "Rust", color: "var(--rust)", file: "rust/src/client.rs", signature: /^\s*pub fn get_payment\(&self, id: &str\)/ },
  { key: "csharp", name: "C#", color: "var(--cs)", file: "csharp/Client.cs", signature: /^\s*public async Task<Payment> GetPaymentAsync\(string id, CancellationToken/ },
] as const;

/** Matrix column labels: the package variants are separate packages (python-py27, java-jdk8). */
const SHORT_NAMES: Readonly<Record<string, string>> = { typescript: "TS", python: "Python", "python-py27": "py27 pkg", java: "Java", "java-jdk8": "jdk8 pkg", go: "Go", rust: "Rust", csharp: "C#" };

const SOURCE_EXTENSIONS = [".ts", ".py", ".java", ".go", ".rs", ".cs"];

function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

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

interface Matrix {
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

function matrixHtml(text: string): { html: string; matrix: Matrix } {
  const matrix = parseMatrix(text);
  const head = matrix.columns
    .map((column) => {
      const [language, version] = column.split("@");
      return `<th title="${escapeHtml(column)}"><span class="lang">${escapeHtml(SHORT_NAMES[language ?? ""] ?? language ?? "")}</span>${escapeHtml(version ?? "")}</th>`;
    })
    .join("");
  const body = matrix.rows
    .map((row) => `<tr><td class="mono">${escapeHtml(row.name)}</td>${row.cells.map((cell) => (cell === "✓" ? '<td><span class="ok" aria-label="passed">✓</span></td>' : `<td><span class="ok fail">${escapeHtml(cell)}</span></td>`)).join("")}</tr>`)
    .join("\n");
  const rest = text.split("\n").filter((line) => !line.startsWith("#"));
  const roundTrip = rest.filter((line) => /cases · /.test(line))[1];
  const coverage = rest.find((line) => line.startsWith("API coverage"));
  const foot = [`<span>Scenarios: <b>${escapeHtml(matrix.summary)}</b></span>`];
  if (roundTrip !== undefined) foot.push(`<span>Schema round-trips: <b>${escapeHtml(roundTrip.trim())}</b></span>`);
  if (coverage !== undefined) foot.push(`<span>${escapeHtml(coverage.trim())}</span>`);
  return {
    html: `<table><thead><tr><th>Scenario</th>${head}</tr></thead><tbody>\n${body}\n</tbody></table><div class="matrix-foot">${foot.join("")}</div>`,
    matrix,
  };
}

/** `sdkloom diff` lines: `  RULE  path: message [typescript minor, …]`, then the verdict. */
export function diffHtml(text: string): string {
  const order = ["typescript", "python", "java", "go", "rust", "csharp"];
  const rows: string[] = [];
  let verdict = "";
  for (const line of text.split("\n")) {
    const change = line.match(/^\s+([A-Z-]+)\s+[\w.]+: (.+) \[(.+)\]$/);
    if (change !== null) {
      const levels = new Map((change[3] ?? "").split(", ").map((part) => part.split(" ") as [string, string]));
      const cells = order.map((language) => {
        const level = levels.get(language) ?? "";
        return `<td><span class="chip ${level === "major" ? "major" : "minor"}">${escapeHtml(level)}</span></td>`;
      });
      rows.push(`<tr><td><span class="mono" style="font-size:12px;color:var(--muted)">${escapeHtml(change[1] ?? "")}</span><br>${escapeHtml(change[2] ?? "")}</td>${cells.join("")}</tr>`);
    } else if (line.startsWith("needs ")) {
      verdict = line.trim();
    }
  }
  if (rows.length === 0) throw new Error("no changes in the diff example");
  return `<table><thead><tr><th>Change</th><th>TS</th><th>Python</th><th>Java</th><th>Go</th><th>Rust</th><th>C#</th></tr></thead><tbody>${rows.join("")}</tbody></table><div class="verdict mono">${escapeHtml(verdict)}</div>`;
}

function loomThreads(lines: Readonly<Record<string, number>>): string {
  return LANGUAGES.map((language, index) => {
    const y = 18 + index * 60;
    const path = `<path class="thread" d="M180 190 C 260 190, 250 ${y + 20}, 330 ${y + 20}" stroke="${language.color}"/>`;
    const chip = `<rect x="330" y="${y}" width="200" height="40" rx="10" fill="var(--surface)" stroke="var(--line)"/><circle cx="348" cy="${y + 20}" r="5" fill="${language.color}"/><text x="362" y="${y + 25}" font-size="13.5" font-weight="700" fill="var(--ink)">${escapeHtml(language.name)}</text><text x="518" y="${y + 25}" font-size="12" text-anchor="end" fill="var(--muted)">${(lines[language.key] ?? 0).toLocaleString("en-US")} lines</text>`;
    return path + chip;
  }).join("\n          ");
}

function bars(lines: Readonly<Record<string, number>>, definition: number): string {
  const max = Math.max(...Object.values(lines));
  const row = (label: string, value: number, color: string, extra = ""): string =>
    `<div class="bar-row${extra}"><span>${escapeHtml(label)}</span><div class="bar"><i style="width:${Math.max(0.6, (100 * value) / max).toFixed(1)}%;background:${color}"></i></div><span class="n">${value.toLocaleString("en-US")}</span></div>`;
  return [row("You write", definition, "var(--accent)", " you"), ...LANGUAGES.map((language) => row(language.name, lines[language.key] ?? 0, language.color))].join("\n        ");
}

function caseStudy(): string {
  const path = join(SITE, "data", "case-study.html");
  if (existsSync(path)) return readFileSync(path, "utf8").trim();
  return '<div class="case"><h3>Case studies</h3><p style="color:var(--muted);margin:0">Moving your SDK? Tell us how it went; the first case studies will be published here.</p></div>';
}

export async function buildSite(): Promise<string> {
  const quiet = { cwd: PAYMENTS, out: () => {}, err: (line: string) => console.error(line) };
  if ((await run(["build"], quiet)) !== 0) throw new Error("examples/payments did not build");

  const lines = Object.fromEntries(LANGUAGES.map((language) => [language.key, sourceLines(join(GENERATED, language.key))]));
  const definition = ["index.ts", "logic.ts"].map((file) => lineCount(join(PAYMENTS, "sdk", file))).reduce((a, b) => a + b, 0);
  const generated = Object.values(lines).reduce((a, b) => a + b, 0);
  const matrixText = readFileSync(join(SITE, "data", "payments-matrix.txt"), "utf8");
  const { html: matrix, matrix: parsed } = matrixHtml(matrixText);
  const checks = parsed.summary.match(/(\d+) passed/)?.[1] ?? "0";
  const date = matrixText.match(/(\d{4}-\d{2}-\d{2})/)?.[1] ?? "";

  const values: Record<string, string> = {
    "stat.definitionLines": definition.toLocaleString("en-US"),
    "stat.generatedLines": generated.toLocaleString("en-US"),
    "stat.ratio": String(Math.round(generated / definition)),
    "stat.checks": Number(checks).toLocaleString("en-US"),
    "stat.scenarios": String(parsed.rows.length),
    "stat.columns": String(parsed.columns.length),
    "stat.date": date,
    "loom.threads": loomThreads(lines),
    "code.definition": escapeHtml(definitionExcerpt()),
    "code.scenario": escapeHtml(readFileSync(join(PAYMENTS, "scenarios", "0002-payment-not-found.json"), "utf8").trimEnd()),
    diff: diffHtml(readFileSync(join(SITE, "data", "diff-example.txt"), "utf8")),
    matrix,
    bars: bars(lines, definition),
    caseStudy: caseStudy(),
  };
  for (const language of LANGUAGES) {
    values[`code.${language.key}`] = escapeHtml(methodWithDoc(readFileSync(join(GENERATED, language.file), "utf8"), language.signature));
  }
  const template = readFileSync(join(SITE, "template.html"), "utf8");
  const page = template.replace(/\{\{([\w.]+)\}\}/g, (_, key: string) => {
    const value = values[key];
    if (value === undefined) throw new Error(`site/template.html uses {{${key}}}, which has no value`);
    return value;
  });
  return page;
}

if (import.meta.main) {
  const page = await buildSite();
  const out = join(SITE, "index.html");
  if (process.argv.includes("--check")) {
    if (!existsSync(out) || readFileSync(out, "utf8") !== page) {
      console.error("site/index.html is out of date: run node scripts/build-site.ts");
      process.exitCode = 1;
    }
  } else {
    writeFileSync(out, page);
    console.log(`wrote site/index.html (${Math.round(page.length / 1024)} KB)`);
  }
}
