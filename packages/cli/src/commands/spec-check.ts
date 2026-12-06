// sdkloom spec check — every requirement has a test; every @requirement tag points to a real requirement.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkRequirementLinks, extractRequirementTags, parseRequirements, type Reference, type Requirement } from "@sdkloom/spec";
import { listFiles, plural, readJson, summary, type Io } from "../io.ts";

const REQUIREMENTS_DIR = "spec/requirements";
const KITS_DIR = "kits";
const TEMPLATE_KIT = "template";
const CASES_DIR = "conformance/cases";

function kitReferences(root: string): Reference[] {
  return listFiles(join(root, KITS_DIR)).flatMap((path) => {
    const area = path.split("/")[1];
    if (area !== "src" && area !== "tests") return [];
    const file = `${KITS_DIR}/${path}`;
    const kind = area === "src" ? "implementation" : "test";
    const kit = path.split("/")[0] ?? "";
    // kits/template is the skeleton for new languages: its requirement id is a placeholder, not a real requirement.
    if (kit === TEMPLATE_KIT) return [];
    return extractRequirementTags(readFileSync(join(root, file), "utf8"), file).map((tag) => ({ ...tag, kind, kit }));
  });
}

function caseReferences(root: string): Reference[] {
  return listFiles(join(root, CASES_DIR))
    .filter((path) => path.endsWith(".json"))
    .flatMap((path) => {
      const file = `${CASES_DIR}/${path}`;
      const result = readJson(join(root, file), file);
      const value = result.ok ? result.value : undefined;
      const requirements: unknown = typeof value === "object" && value !== null ? (value as Record<string, unknown>)["requirements"] : undefined;
      if (!Array.isArray(requirements)) return [];
      return requirements
        .filter((id): id is string => typeof id === "string")
        .map((id): Reference => ({ id, file, line: 1, kind: "test" }));
    });
}

export function specCheck(io: Io): number {
  const root = io.cwd;
  const parsed = listFiles(join(root, REQUIREMENTS_DIR))
    .filter((path) => path.endsWith(".md"))
    .map((path) => {
      const file = `${REQUIREMENTS_DIR}/${path}`;
      return parseRequirements(readFileSync(join(root, file), "utf8"), file);
    });
  const requirements: Requirement[] = parsed.flatMap((result) => result.requirements);

  const lines = [
    ...parsed.flatMap((result) => result.errors).map((error) => `${error.file}:${error.line} PARSE ${error.message}`),
    ...checkRequirementLinks(requirements, [...kitReferences(root), ...caseReferences(root)]).map(
      (issue) => `${issue.file}:${issue.line} ${issue.code} ${issue.message}`,
    ),
  ];
  lines.forEach((line) => io.out(line));
  io.out(summary(plural(requirements.length, "requirement"), lines.length));
  return lines.length === 0 ? 0 : 1;
}
