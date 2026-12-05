// Human-readable release notes: a CHANGELOG entry for every release and, for a major release, a migration guide with
// before/after code in each language.

import type { Ir, Operation } from "@sdkloom/ir";
import { LANGUAGES, type Bump, type Change, type Language } from "./diff.ts";

const snake = (name: string): string => name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^A-Za-z0-9]+/g, "_").toLowerCase();
const camel = (name: string): string =>
  name
    .split(/[^A-Za-z0-9]+/)
    .filter((part) => part !== "")
    .map((part, index) => (index === 0 ? part.charAt(0).toLowerCase() + part.slice(1) : part.charAt(0).toUpperCase() + part.slice(1)))
    .join("");
const pascal = (name: string): string => camel(name).charAt(0).toUpperCase() + camel(name).slice(1);

/** "all languages", "java" or "python, java": where, among the SDK's languages, a change has the given bump. */
function where(change: Change, bump: Bump, languages: readonly Language[]): string {
  const affected = languages.filter((language) => change.bump[language] === bump);
  return affected.length === languages.length ? "all languages" : affected.join(", ");
}

function strongest(change: Change, languages: readonly Language[]): Bump {
  return languages.map((language) => change.bump[language]).reduce<Bump>((best, bump) => (bump === "major" || (bump === "minor" && best === "patch") ? bump : best), "patch");
}

/** languages: the SDK's target languages; a change that only breaks a language the SDK does not have is not breaking. */
export function changelogEntry(version: string, date: string, changes: readonly Change[], languages: readonly Language[] = LANGUAGES): string {
  const lines = [`## ${version} — ${date}`, ""];
  const breaking = changes.filter((change) => strongest(change, languages) === "major");
  const minor = changes.filter((change) => strongest(change, languages) === "minor");
  if (changes.length === 0) lines.push("No API changes.", "");
  if (breaking.length > 0) {
    lines.push("### Breaking", "");
    breaking.forEach((change) => lines.push(`- \`${change.path}\`: ${change.message} (${where(change, "major", languages)})`));
    lines.push("");
  }
  if (minor.length > 0) {
    lines.push("### Added and changed", "");
    minor.forEach((change) => lines.push(`- \`${change.path}\`: ${change.message}`));
    lines.push("");
  }
  return lines.join("\n");
}

/** How a caller writes one operation call in a language. */
export function callSignature(operation: Operation, language: Language): string {
  const path = operation.params.filter((param) => param.in === "path");
  const named = operation.params.filter((param) => param.in !== "path");
  const body = operation.body === undefined ? [] : ["body"];
  if (language === "typescript") {
    const args = [...path.map((param) => (/^[A-Za-z_$][\w$]*$/.test(param.name) ? param.name : JSON.stringify(param.name))), ...named.map((param) => `${JSON.stringify(param.name).replace(/^"([A-Za-z_$][\w$]*)"$/, "$1")}${param.optional ? "?" : ""}`), ...body];
    return `await client.${operation.name}(${args.length === 0 ? "" : `{ ${args.join(", ")} }`})`;
  }
  if (language === "python") {
    return `client.${snake(operation.name)}(${[...path.map((param) => snake(param.name)), ...body, ...named.map((param) => `${snake(param.name)}=…`)].join(", ")})`;
  }
  if (language === "csharp") {
    const params = named.length === 0 ? [] : [`new ${pascal(operation.name)}Params { … }`];
    return `await client.${pascal(operation.name)}Async(${[...path.map((param) => camel(param.name)), ...body, ...params].join(", ")})`;
  }
  if (language === "rust") {
    const params = named.length === 0 ? [] : [`&${pascal(operation.name)}Params { … }`];
    return `client.${snake(operation.name)}(${[...path.map((param) => `&${snake(param.name)}`), ...body.map((item) => `&${item}`), ...params].join(", ")})?`;
  }
  if (language === "go") {
    const params = named.length === 0 ? [] : [`${pascal(operation.name)}Params{…}`];
    return `client.${pascal(operation.name)}(${["ctx", ...path.map((param) => camel(param.name)), ...body, ...params].join(", ")})`;
  }
  const params = named.length === 0 ? [] : [`${pascal(operation.name)}Params.builder()…build()`];
  return `client.${camel(operation.name)}(${[...path.map((param) => camel(param.name)), ...body, ...params].join(", ")})`;
}

/** How a caller reads a field of a model in a language. */
function fieldRead(model: string, field: string, language: Language): string {
  const value = camel(model);
  if (language === "python") return `${snake(model)}.${snake(field)}`;
  if (language === "java") return `${value}.${camel(field)}()`;
  if (language === "go") return `${value}.${pascal(field)}`;
  if (language === "rust") return `${snake(model)}.${snake(field)}`;
  if (language === "csharp") return `${value}.${pascal(field)}`;
  return /^[A-Za-z_$][\w$]*$/.test(field) ? `${value}.${field}` : `${value}[${JSON.stringify(field)}]`;
}

const FENCE: Readonly<Record<Language, string>> = { typescript: "ts", python: "python", java: "java", go: "go", rust: "rust", csharp: "csharp" };

function code(language: Language, before: string, after: string): string[] {
  return [`**${language}**`, "", `\`\`\`${FENCE[language]}`, `// before`.replace("//", language === "python" ? "#" : "//"), before, `// after`.replace("//", language === "python" ? "#" : "//"), after, "```", ""];
}

/** A migration guide for a major release: every breaking change, with before/after code where the call site changes. */
export function migrationGuide(version: string, before: Ir, after: Ir, changes: readonly Change[], languages: readonly Language[] = LANGUAGES): string {
  const breaking = changes.filter((change) => strongest(change, languages) === "major");
  const lines = [`# Migrating to ${version}`, "", `${breaking.length} breaking change${breaking.length === 1 ? "" : "s"}.`, ""];
  for (const change of breaking) {
    lines.push(`## \`${change.path}\``, "", `${change.message}. Breaking in: ${where(change, "major", languages)}.`, "");
    const parts = change.path.split(".");
    const affected = languages.filter((language) => change.bump[language] === "major");
    if (parts[0] === "operations") {
      const old = before.operations.find((operation) => operation.name === parts[1]);
      const now = after.operations.find((operation) => operation.name === parts[1]);
      for (const language of affected) {
        lines.push(...code(language, old === undefined ? "(not available)" : callSignature(old, language), now === undefined ? "(removed)" : callSignature(now, language)));
      }
    } else if (parts[0] === "types" && parts.length === 3) {
      const [, model = "", field = ""] = parts;
      for (const language of affected) {
        lines.push(...code(language, fieldRead(model, field, language), change.rule === "FIELD-REMOVED" ? "(removed)" : `${fieldRead(model, field, language)}  // ${change.message}`));
      }
    }
  }
  return lines.join("\n");
}
