// The agent guidance of a generated package (AGENTS.md and llms.txt), built from the IR and the target. Generators are
// not involved: the files are added to a built target, and to its lock entry, when the config sets docs.agents.

import { agentsMarkdown, createFileTree, llmsText, withLockedFiles, type GuideEntry, type PackageGuide } from "@sdkloom/codegen";
import { middlewareOptions, nameWords, envVariable, packageKind, type Ir, type TypeNode } from "@sdkloom/ir";
import type { Language, TargetBuild } from "./kits.ts";

export const AGENTS_FILE = "AGENTS.md";
export const LLMS_FILE = "llms.txt";
/** What the lock traces the guidance files to. */
const GUIDE_TRACE = ["ir:docs"];

const capital = (word: string): string => `${word.charAt(0).toUpperCase()}${word.slice(1)}`;

/**
 * An operation or function name as each language's client spells it: camelCase (TypeScript, Java), snake_case (Python,
 * Rust), PascalCase (Go) and PascalCase with Async (C# client methods).
 */
export function memberName(language: Language, name: string, kind: "operation" | "logic"): string {
  const words = nameWords(name);
  if (words.length === 0) return name;
  switch (language) {
    case "python":
    case "rust":
      return words.join("_");
    case "go":
      return words.map(capital).join("");
    case "csharp":
      return `${words.map(capital).join("")}${kind === "operation" ? "Async" : ""}`;
    default:
      return `${words[0]}${words.slice(1).map(capital).join("")}`;
  }
}

/** The command an application runs to add the package at this version. */
export function installCommand(language: Language, packageName: string, version: string): string {
  switch (language) {
    case "typescript":
      return `npm install ${packageName}@${version}`;
    case "python":
      return `pip install ${packageName}==${version}`;
    case "java":
      return `<dependency> ${packageName.split(":").join(" / ")} / ${version} </dependency>  (Maven: groupId / artifactId / version)`;
    case "go":
      return `go get ${packageName}@v${version}`;
    case "rust":
      return `cargo add ${packageName}@${version}`;
    case "csharp":
      return `dotnet add package ${packageName} --version ${version}`;
  }
}

function typeText(node: TypeNode): string {
  switch (node.kind) {
    case "primitive":
      return node.name;
    case "ref":
      return node.name;
    case "list":
      return `list<${typeText(node.item)}>`;
    case "map":
      return `map<string, ${typeText(node.value)}>`;
    case "enum":
      return node.values.map((value) => JSON.stringify(value)).join(" | ");
    default:
      return node.kind;
  }
}

const withDoc = (entry: GuideEntry, doc: string | undefined, deprecated: string | undefined): GuideEntry => ({
  ...entry,
  ...(doc === undefined ? {} : { doc }),
  ...(deprecated === undefined ? {} : { deprecated }),
});

/** The language-neutral guide of one target, in the target language's names. */
export function packageGuide(ir: Ir, target: Pick<TargetBuild, "language" | "packageName">, version: string): PackageGuide {
  const { language } = target;
  const operations = ir.operations.map((operation) => withDoc({ name: memberName(language, operation.name, "operation"), detail: `${operation.method} ${operation.path}` }, operation.doc, operation.deprecated));
  const logic = (ir.logic ?? []).map((fn) =>
    withDoc({ name: memberName(language, fn.name, "logic"), detail: `(${fn.input.map((field) => `${field.name}: ${typeText(field.type)}`).join(", ")}) -> ${typeText(fn.returns)}` }, fn.doc, undefined),
  );
  const models = ir.types.map((type) => withDoc({ name: type.name }, type.doc, type.deprecated));
  const errorNames = [...new Set(ir.operations.flatMap((operation) => operation.errors.map((error) => error.name)))];
  const environment = middlewareOptions(ir)
    .filter((field) => !field.optional && field.type.kind === "primitive" && (field.type.name === "secret" || field.type.name === "string"))
    .map((field) => envVariable(ir, field));
  return {
    title: ir.name,
    ...(ir.doc === undefined ? {} : { summary: ir.doc }),
    language,
    packageName: target.packageName,
    version,
    install: installCommand(language, target.packageName, version),
    kind: packageKind(ir),
    operations,
    logic,
    models,
    errors: errorNames.map((name) => ({ name })),
    environment,
  };
}

/** The guidance files of one target, at the root of its output directory. */
export function guideFiles(ir: Ir, target: Pick<TargetBuild, "language" | "packageName">, version: string): ReadonlyMap<string, string> {
  const guide = packageGuide(ir, target, version);
  return createFileTree([
    [AGENTS_FILE, agentsMarkdown(guide)],
    [LLMS_FILE, llmsText(guide)],
  ]);
}

/** `target` with AGENTS.md and llms.txt added to its files and lock entry. A generated file of the same name wins. */
export function withAgentGuide(ir: Ir, target: TargetBuild, version: string): TargetBuild {
  const extra = createFileTree([...guideFiles(ir, target, version)].filter(([path]) => !target.files.has(path)));
  if (extra.size === 0) return target;
  return {
    ...target,
    files: createFileTree([...target.files, ...extra]),
    lockFile: withLockedFiles(target.lockFile, extra, GUIDE_TRACE),
  };
}
