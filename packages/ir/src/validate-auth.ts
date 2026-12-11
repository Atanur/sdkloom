// Validates per-operation authentication: `skip`, `auth`, the `auth` flag of middleware and credential config fields.

import { checkNameList, isNonEmptyString, isRecord, type Report } from "./checks.ts";

/** What the operation checks need to know about the SDK's middleware. */
export interface AuthContext {
  /** Names in Ir.use, in order. */
  readonly sdkUse: readonly string[];
  /** Middleware declared with `auth: true`. */
  readonly authMiddlewares: ReadonlySet<string>;
}

function names(value: unknown): string[] {
  return Array.isArray(value) ? value.filter(isNonEmptyString) : [];
}

/** The auth flag and credential fields of each middleware, and the context operations are checked with. */
export function checkMiddlewareAuth(middlewares: unknown, use: unknown, report: Report): AuthContext {
  const authMiddlewares = new Set<string>();
  (Array.isArray(middlewares) ? middlewares : []).forEach((middleware: unknown, index) => {
    if (!isRecord(middleware)) return;
    const path = `middlewares[${index}]`;
    if ("auth" in middleware && middleware["auth"] !== true) report(`${path}.auth`, "must be true when present");
    if (middleware["auth"] === true && isNonEmptyString(middleware["name"])) authMiddlewares.add(middleware["name"]);
    (Array.isArray(middleware["config"]) ? middleware["config"] : []).forEach((field: unknown, fieldIndex) => {
      if (!isRecord(field) || !("credential" in field)) return;
      const fieldPath = `${path}.config[${fieldIndex}].credential`;
      if (field["credential"] !== true) report(fieldPath, "must be true when present");
      const type = field["type"];
      if (!isRecord(type) || type["kind"] !== "primitive" || type["name"] !== "secret") report(fieldPath, "is only allowed on a secret field");
    });
  });
  return { sdkUse: names(use), authMiddlewares };
}

/** An operation's `skip` names SDK-wide middleware; its `auth` alternatives agree with `use` and `skip`. */
export function checkOperationAuth(operation: Record<string, unknown>, path: string, known: ReadonlySet<string>, context: AuthContext, report: Report): void {
  const skip = names(operation["skip"]);
  if ("skip" in operation) {
    checkNameList(operation["skip"], `${path}.skip`, report);
    skip.forEach((name, index) => {
      if (!context.sdkUse.includes(name)) report(`${path}.skip[${index}]`, `${name} is not SDK-wide middleware (Ir.use)`);
      if (skip.indexOf(name) !== index) report(`${path}.skip[${index}]`, `duplicate ${name}`);
    });
  }
  if (!("auth" in operation)) return;
  const auth = operation["auth"];
  if (!Array.isArray(auth)) {
    report(`${path}.auth`, "must be a list of alternatives");
    return;
  }
  const use = names(operation["use"]);
  const named = new Set<string>();
  auth.forEach((alternative: unknown, index) => {
    const altPath = `${path}.auth[${index}]`;
    checkNameList(alternative, altPath, report);
    names(alternative).forEach((name, nameIndex) => {
      named.add(name);
      if (!known.has(name)) report(`${altPath}[${nameIndex}]`, `unknown middleware ${name}`);
      else if (skip.includes(name)) report(`${altPath}[${nameIndex}]`, `${name} is in skip`);
      else if (!context.sdkUse.includes(name) && !use.includes(name)) report(`${altPath}[${nameIndex}]`, `${name} does not run for this operation (add it to use)`);
    });
  });
  for (const name of context.sdkUse) {
    if (context.authMiddlewares.has(name) && !named.has(name) && !skip.includes(name)) report(`${path}.skip`, `authentication middleware ${name} is not in auth and must be skipped`);
  }
}
