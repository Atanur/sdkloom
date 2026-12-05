// Small helpers shared by the IR validators. Every check reports "<path>: <message>".

export type Report = (path: string, message: string) => void;

export const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

export function join(path: string, key: string): string {
  return path === "" ? key : `${path}.${key}`;
}

/** Returns the list, or reports and returns [] when the value is not an array. */
export function listAt(value: unknown, path: string, report: Report): readonly unknown[] {
  if (Array.isArray(value)) return value;
  report(path, "must be a list");
  return [];
}

export function checkOptionalText(record: Record<string, unknown>, key: string, path: string, report: Report): void {
  if (key in record && typeof record[key] !== "string") report(join(path, key), "must be a string");
}

export function checkBoolean(record: Record<string, unknown>, key: string, path: string, report: Report): void {
  if (typeof record[key] !== "boolean") report(join(path, key), "must be a boolean");
}

export function checkOneOf(value: unknown, allowed: readonly string[], path: string, report: Report): void {
  if (typeof value !== "string" || !allowed.includes(value)) report(path, `must be one of ${allowed.join(", ")}`);
}

/** Reports every entry that is not a non-empty string. */
export function checkNameList(value: unknown, path: string, report: Report): void {
  listAt(value, path, report).forEach((entry, index) => {
    if (!isNonEmptyString(entry)) report(`${path}[${index}]`, "must be a non-empty string");
  });
}

/** Tracks names and reports the second and later occurrences of each. */
export function createDuplicateTracker(label: string, report: Report): (name: string, path: string) => void {
  const seen = new Set<string>();
  return (name, path) => {
    if (seen.has(name)) report(path, `duplicate ${label} ${name}`);
    seen.add(name);
  };
}
