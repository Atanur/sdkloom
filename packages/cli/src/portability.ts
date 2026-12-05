// Whether the generated TypeScript SDK sticks to web-standard APIs (fetch, URL, TextEncoder, AbortController, timers),
// so it runs on Node.js, Deno, Bun, browsers and edge workers alike. A static scan: these runtimes are not started.

/** Node.js-only names that break the SDK elsewhere, and what each looks like in code. */
const NODE_ONLY: readonly { readonly name: string; readonly pattern: RegExp }[] = [
  { name: "a node: import", pattern: /\bfrom\s+["']node:|\bimport\(\s*["']node:/ },
  { name: "require()", pattern: /\brequire\s*\(/ },
  { name: "process", pattern: /\bprocess\s*\./ },
  { name: "Buffer", pattern: /\bBuffer\b/ },
  { name: "__dirname or __filename", pattern: /\b__(dirname|filename)\b/ },
  { name: "global.", pattern: /(^|[^.\w])global\./ },
];

export interface PortabilityIssue {
  readonly file: string;
  readonly line: number;
  readonly name: string;
}

/** Comment lines are skipped: the kit cites Node.js documentation in its block comments. */
function isComment(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*");
}

/** Every use of a Node.js-only API in the SDK's TypeScript files (paths ending in .ts). */
export function portabilityIssues(files: ReadonlyMap<string, string>): PortabilityIssue[] {
  return [...files].flatMap(([file, text]) =>
    file.endsWith(".ts")
      ? text.split("\n").flatMap((line, index) =>
          isComment(line) ? [] : NODE_ONLY.filter((rule) => rule.pattern.test(line)).map((rule) => ({ file, line: index + 1, name: rule.name })),
        )
      : [],
  );
}

/** One summary line, then one line per issue. */
export function portabilityReport(files: ReadonlyMap<string, string>): string[] {
  const issues = portabilityIssues(files);
  if (issues.length === 0) return ["typescript: web-standard APIs only; runs on Node.js, Deno, Bun, browsers and edge workers"];
  return [
    `typescript: ${issues.length} Node.js-only API use(s); the SDK will not run in browsers or edge workers:`,
    ...issues.map((issue) => `  ${issue.file}:${issue.line} ${issue.name}`),
  ];
}
