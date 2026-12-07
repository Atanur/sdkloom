// sdkloom conformance check — validates conformance/index.json, every case file and not-applicable.json.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { validateCase, validateIndex, validateNotApplicable } from "@sdkloom/conformance";
import { listFiles, plural, readJson, summary, type Io } from "../io.ts";
import { LANGUAGE_MODULES } from "../languages/index.ts";

const DIR = "conformance";
const INDEX = `${DIR}/index.json`;
const NOT_APPLICABLE = `${DIR}/not-applicable.json`;
const CASES_DIR = `${DIR}/cases`;

function caseIssues(root: string, path: string): string[] {
  const file = `${CASES_DIR}/${path}`;
  const result = readJson(join(root, file), file);
  if (!result.ok) return [result.message];
  const expectedId = path.replace(/\.json$/, "");
  const value = result.value;
  const id: unknown = typeof value === "object" && value !== null ? (value as Record<string, unknown>)["id"] : undefined;
  const mismatch = typeof id === "string" && id !== expectedId ? [`id: must match the file name ${expectedId}`] : [];
  return [...validateCase(value), ...mismatch].map((message) => `${file} ${message}`);
}

function notApplicableIssues(root: string, caseIds: ReadonlySet<string>): string[] {
  if (!existsSync(join(root, NOT_APPLICABLE))) return [];
  const result = readJson(join(root, NOT_APPLICABLE), NOT_APPLICABLE);
  if (!result.ok) return [result.message];
  return validateNotApplicable(result.value, caseIds, new Set(LANGUAGE_MODULES.map((module) => module.language))).map((message) => `${NOT_APPLICABLE} ${message}`);
}

export function conformanceCheck(io: Io): number {
  const root = io.cwd;
  const index = readJson(join(root, INDEX), INDEX);
  if (!index.ok) {
    io.err(index.message);
    return 1;
  }

  const caseFiles = listFiles(join(root, CASES_DIR)).filter((path) => path.endsWith(".json"));
  const caseIds = new Set(caseFiles.map((path) => path.replace(/\.json$/, "")));

  const lines = [
    ...caseFiles.flatMap((path) => caseIssues(root, path)),
    ...validateIndex(index.value, caseIds).map((message) => `${INDEX} ${message}`),
    ...notApplicableIssues(root, caseIds),
  ].sort();
  lines.forEach((line) => io.out(line));
  io.out(summary(plural(caseFiles.length, "case"), lines.length));
  return lines.length === 0 ? 0 : 1;
}
