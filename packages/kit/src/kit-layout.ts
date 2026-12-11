// The layout a contributed kit must have before its blocks are worth checking: kit.json and versions.json, runtime files
// in src/ that each hold at least one block, tests in tests/, and nothing left over from kits/template. Pure: it reads
// the paths and texts it is given, so the CLI and tests share it.

export type LayoutCode =
  | "LAYOUT001" // kit.json missing
  | "LAYOUT002" // versions.json missing
  | "LAYOUT003" // no runtime files in src/
  | "LAYOUT004" // no tests in tests/
  | "LAYOUT005" // a runtime file without any @block
  | "LAYOUT006" // template content left in a contributed kit
  | "LAYOUT007"; // kit.json still names the template

export interface LayoutIssue {
  readonly code: LayoutCode;
  readonly file: string;
  readonly message: string;
}

export interface KitLayoutInput {
  /** kit.json "name", when kit.json could be read. */
  readonly name?: string;
  /** Every file of the kit directory, paths relative to it with "/". */
  readonly files: readonly { readonly path: string; readonly text: string }[];
  /** The skeleton itself (kits/template) may keep its synthetic content. */
  readonly template: boolean;
}

/** Markers only kits/template has: its synthetic source host and its comments. */
const TEMPLATE_MARKERS = ["docs.example.org", "Skeleton kit file", "TEMPLATE-EXAMPLE-001"];

export function checkKitLayout(input: KitLayoutInput): LayoutIssue[] {
  const paths = new Set(input.files.map((file) => file.path));
  const runtime = input.files.filter((file) => file.path.startsWith("src/"));
  const tests = input.files.filter((file) => file.path.startsWith("tests/"));
  const issues: LayoutIssue[] = [
    ...(paths.has("kit.json") ? [] : [{ code: "LAYOUT001" as const, file: "kit.json", message: "kit.json is missing: { name, language, version, supports }" }]),
    ...(paths.has("versions.json") ? [] : [{ code: "LAYOUT002" as const, file: "versions.json", message: "versions.json is missing: { default: { range, test } }" }]),
    ...(runtime.length === 0 ? [{ code: "LAYOUT003" as const, file: "src/", message: "src/ has no runtime files" }] : []),
    ...(tests.length === 0 ? [{ code: "LAYOUT004" as const, file: "tests/", message: "tests/ has no tests; every block names its tests with @tests" }] : []),
    ...runtime.filter((file) => !/@block\b/.test(file.text)).map((file) => ({ code: "LAYOUT005" as const, file: file.path, message: "has no @block; runtime code must sit in cited blocks" })),
  ];
  if (input.template) return issues;
  const leftovers = input.files
    .filter((file) => TEMPLATE_MARKERS.some((marker) => file.text.includes(marker)))
    .map((file) => ({ code: "LAYOUT006" as const, file: file.path, message: `still has template content (${TEMPLATE_MARKERS.filter((marker) => file.text.includes(marker)).join(", ")}); replace it with real blocks and primary sources` }));
  const named = input.name === "template" ? [{ code: "LAYOUT007" as const, file: "kit.json", message: 'kit.json "name" is still "template"' }] : [];
  return [...issues, ...leftovers, ...named];
}
