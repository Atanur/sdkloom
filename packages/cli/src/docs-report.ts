// The documentation and example coverage report behind `sdkloom docs coverage`: per target language, whether the
// generated README has install and first-call guidance, how many compiled examples it has and which operations and
// logic functions they show, whether agent guidance is generated, and the doc-comment coverage of the public API (the
// same for every language, as every generator writes the definition's docs).

import { readmeExamples, type FileTree } from "@sdkloom/codegen";
import { docCoverage, packageKind, percentOf, type DocCount, type DocCoverage, type Ir, type PackageKind } from "@sdkloom/ir";
import type { Language, TargetBuild } from "./kits.ts";
import { AGENTS_FILE, LLMS_FILE } from "./package-guide.ts";

const README = "README.md";

/** The fence info strings a README uses for each language's examples. */
export const FENCES: Readonly<Record<Language, readonly string[]>> = {
  typescript: ["ts", "typescript"],
  python: ["python", "py"],
  java: ["java"],
  go: ["go"],
  rust: ["rust"],
  csharp: ["csharp", "cs"],
};

const INSTALL = /^#{1,6}\s.*\binstall/im;
const INSTALL_COMMAND = /\b(npm install|pip install|go get|cargo add|dotnet add package|<dependency>|implementation\s*\(|\[dependencies\])/i;

export interface TargetDocs {
  readonly target: string;
  readonly language: Language;
  readonly readme: {
    readonly present: boolean;
    /** An install heading or an install command. */
    readonly install: boolean;
    /** At least one complete example in the target's own language. */
    readonly firstCall: boolean;
    readonly examples: number;
  };
  /** Operations and logic functions some example calls. */
  readonly examplesCover: DocCount & { readonly percent: number; readonly missing: readonly string[] };
  readonly agentGuide: { readonly agents: boolean; readonly llms: boolean };
  /** What is missing, as sentences an author can act on. */
  readonly gaps: readonly string[];
}

export interface DocsReport {
  readonly sdk: string;
  readonly kind: PackageKind;
  readonly coverage: DocCoverage;
  readonly targets: readonly TargetDocs[];
}

/** Identifiers in code, lower-cased with underscores removed, so createCharge, create_charge and CreateChargeAsync meet. */
function identifiers(code: string): Set<string> {
  return new Set((code.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []).map((word) => word.replaceAll("_", "").toLowerCase()));
}

const normalized = (name: string): string => name.replace(/[^A-Za-z0-9]/g, "").toLowerCase();

function targetDocs(ir: Ir, target: Pick<TargetBuild, "name" | "language" | "files">): TargetDocs {
  const files: FileTree = target.files;
  const readme = files.get(README);
  const examples = readme === undefined ? [] : readmeExamples(readme, FENCES[target.language]);
  const seen = identifiers(examples.map((example) => example.code).join("\n"));
  const callable = [...ir.operations.map((operation) => operation.name), ...(ir.logic ?? []).map((fn) => fn.name)];
  const missing = callable.filter((name) => !seen.has(normalized(name)) && !seen.has(`${normalized(name)}async`));
  const count = { total: callable.length, documented: callable.length - missing.length };
  const install = readme !== undefined && (INSTALL.test(readme) || INSTALL_COMMAND.test(readme));
  const agentGuide = { agents: files.has(AGENTS_FILE), llms: files.has(LLMS_FILE) };
  const gaps = [
    ...(readme === undefined ? ["no README.md is generated"] : []),
    ...(readme !== undefined && !install ? ["README.md has no install guidance"] : []),
    ...(readme !== undefined && examples.length === 0 ? [`README.md has no ${target.language} example of a first call`] : []),
    ...(missing.length === 0 ? [] : [`no example shows ${missing.join(", ")}`]),
    ...(agentGuide.agents && agentGuide.llms ? [] : ["no agent guidance; set docs: { agents: true } in sdkloom.config.ts"]),
  ];
  return {
    target: target.name,
    language: target.language,
    readme: { present: readme !== undefined, install, firstCall: examples.length > 0, examples: examples.length },
    examplesCover: { ...count, percent: percentOf(count), missing },
    agentGuide,
    gaps,
  };
}

/** The report for every built target, in build order. */
export function docsReport(ir: Ir, targets: readonly Pick<TargetBuild, "name" | "language" | "files">[]): DocsReport {
  return { sdk: ir.name, kind: packageKind(ir), coverage: docCoverage(ir), targets: targets.map((target) => targetDocs(ir, target)) };
}

const mark = (ok: boolean): string => (ok ? "✓" : "✗");

/** The report as lines for a terminal. */
export function formatDocsReport(report: DocsReport): string[] {
  const { coverage } = report;
  const undocumented = coverage.items.filter((item) => !item.documented);
  return [
    `${report.sdk} (${report.kind}): ${coverage.percent}% of the public API documented (${coverage.documented}/${coverage.total})`,
    ...Object.entries(coverage.byKind)
      .filter(([, count]) => count.total > 0)
      .map(([kind, count]) => `  ${kind}: ${count.documented}/${count.total}`),
    ...(undocumented.length === 0 ? [] : [`  undocumented: ${undocumented.map((item) => item.name).join(", ")}`]),
    "",
    ...report.targets.flatMap((target) => [
      `${target.target}: README ${mark(target.readme.present)} install ${mark(target.readme.install)} first call ${mark(target.readme.firstCall)} examples ${target.readme.examples} (cover ${target.examplesCover.percent}%) AGENTS.md ${mark(target.agentGuide.agents)} llms.txt ${mark(target.agentGuide.llms)}`,
      ...target.gaps.map((gap) => `  - ${gap}`),
    ]),
  ];
}
