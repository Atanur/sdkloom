// Shared helpers for conformance validators. Each check reports "<path>: <message>".

export type Report = (path: string, message: string) => void;

export const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;
export const LEVELS = ["MUST", "SHOULD", "MAY"] as const;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

export function checkOneOf(value: unknown, allowed: readonly string[], path: string, report: Report): void {
  if (typeof value !== "string" || !allowed.includes(value)) report(path, `must be one of ${allowed.join(", ")}`);
}

/** Checks an optional { name: string } map such as headers or query parameters. */
export function checkStringMap(record: Record<string, unknown>, key: string, path: string, report: Report): void {
  if (!(key in record)) return;
  const value = record[key];
  if (!isRecord(value)) {
    report(`${path}.${key}`, "must be an object");
    return;
  }
  Object.entries(value)
    .filter(([, entry]) => typeof entry !== "string")
    .forEach(([name]) => report(`${path}.${key}.${name}`, "must be a string"));
}

export function collect(check: (report: Report) => void): string[] {
  const issues: string[] = [];
  check((path, message) => {
    issues.push(`${path}: ${message}`);
  });
  return issues.sort();
}
