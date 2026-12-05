// Numbered requirements (docs/05-testing.md, part C).
// Format in spec/requirements/*.md:   ### SDKL-HTTP-003 (MUST) — status: stable
// followed by the requirement text until the next heading.

export type Level = "MUST" | "SHOULD" | "MAY";
export type Status = "draft" | "stable";

export interface Requirement {
  readonly id: string;
  readonly level: Level;
  readonly status: Status;
  readonly text: string;
  readonly file: string;
  readonly line: number;
}

export interface RequirementError {
  readonly file: string;
  readonly line: number;
  readonly message: string;
}

/** A place that claims to implement or test a requirement (`@requirement ID`). */
export interface Reference {
  readonly id: string;
  readonly file: string;
  readonly line: number;
  readonly kind: "implementation" | "test";
}

export interface RequirementIssue {
  readonly code: "REQ001" | "REQ002";
  readonly file: string;
  readonly line: number;
  readonly message: string;
}

const REQUIREMENT_HEADING = /^###\s/;
const ANY_HEADING = /^#{1,6}\s/;
const HEADING = /^###\s+(\S+)\s+\((MUST|SHOULD|MAY)\)\s+(?:—|-)\s+status:\s+(draft|stable)\s*$/;
const ID = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+$/;
const TAG = /@requirement\s+(\S+)/;
const HEADING_HELP = "invalid requirement heading; expected: ### ID (MUST|SHOULD|MAY) — status: draft|stable";

interface Draft {
  readonly id: string;
  readonly level: Level;
  readonly status: Status;
  readonly line: number;
  readonly body: string[];
}

export function parseRequirements(text: string, file: string): { requirements: Requirement[]; errors: RequirementError[] } {
  const requirements: Requirement[] = [];
  const errors: RequirementError[] = [];
  const seen = new Set<string>();
  let current: Draft | null = null;

  const flush = (): void => {
    if (current === null) return;
    const body = current.body.join("\n").trim();
    if (body === "") errors.push({ file, line: current.line, message: `requirement ${current.id} has no text` });
    requirements.push({ id: current.id, level: current.level, status: current.status, text: body, file, line: current.line });
    current = null;
  };

  text.split("\n").forEach((line, index) => {
    const lineNumber = index + 1;
    if (!ANY_HEADING.test(line)) {
      current?.body.push(line);
      return;
    }
    flush();
    if (!REQUIREMENT_HEADING.test(line)) return;

    const match = HEADING.exec(line);
    const id = match?.[1];
    if (match === null || id === undefined || !ID.test(id)) {
      errors.push({ file, line: lineNumber, message: HEADING_HELP });
      return;
    }
    if (seen.has(id)) {
      errors.push({ file, line: lineNumber, message: `duplicate requirement ${id}` });
      return;
    }
    seen.add(id);
    current = { id, level: match[2] as Level, status: match[3] as Status, line: lineNumber, body: [] };
  });
  flush();

  return { requirements, errors };
}

/** Finds `@requirement ID` tags in any source or test file. */
export function extractRequirementTags(text: string, file: string): { id: string; file: string; line: number }[] {
  return text.split("\n").flatMap((line, index) => {
    const id = TAG.exec(line)?.[1];
    return id === undefined ? [] : [{ id, file, line: index + 1 }];
  });
}

function byLocation(a: RequirementIssue, b: RequirementIssue): number {
  if (a.file !== b.file) return a.file < b.file ? -1 : 1;
  if (a.line !== b.line) return a.line - b.line;
  return a.code < b.code ? -1 : a.code > b.code ? 1 : 0;
}

/** REQ001: a reference to an unknown requirement. REQ002: a requirement no test refers to. */
export function checkRequirementLinks(requirements: readonly Requirement[], references: readonly Reference[]): RequirementIssue[] {
  const known = new Set(requirements.map((requirement) => requirement.id));
  const tested = new Set(references.filter((reference) => reference.kind === "test").map((reference) => reference.id));

  const unknown = references
    .filter((reference) => !known.has(reference.id))
    .map((reference): RequirementIssue => ({ code: "REQ001", file: reference.file, line: reference.line, message: `unknown requirement ${reference.id}` }));
  const untested = requirements
    .filter((requirement) => !tested.has(requirement.id))
    .map((requirement): RequirementIssue => ({ code: "REQ002", file: requirement.file, line: requirement.line, message: `${requirement.id} has no test` }));

  return [...unknown, ...untested].sort(byLocation);
}
