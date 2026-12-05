// Validates a whole IR document. Returns "<path>: <message>" strings, sorted; empty means valid.

import {
  checkBoolean,
  checkNameList,
  checkOneOf,
  checkOptionalText,
  createDuplicateTracker,
  IDENTIFIER,
  isNonEmptyString,
  isRecord,
  listAt,
  type Report,
} from "./checks.ts";
import type { HttpMethod, ParamLocation, Stability } from "./ir.ts";
import { checkFields, checkTypeNode, type TypeContext } from "./validate-types.ts";

interface OperationContext extends TypeContext {
  /** Names of declared middleware. */
  readonly middlewares: ReadonlySet<string>;
}

const METHODS: readonly HttpMethod[] = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const LOCATIONS: readonly ParamLocation[] = ["path", "query", "header"];
const STABILITIES: readonly Stability[] = ["stable", "beta", "experimental"];
const PLACEHOLDER = /\{([^{}]+)\}/g;
const MIN_ERROR_STATUS = 400;
const MAX_ERROR_STATUS = 599;

function checkServers(value: unknown, report: Report): ReadonlySet<string> {
  const servers = listAt(value, "servers", report);
  if (Array.isArray(value) && servers.length === 0) report("servers", "must list at least one server");
  const names = new Set<string>();
  const track = createDuplicateTracker("server", report);
  servers.forEach((server, index) => {
    const path = `servers[${index}]`;
    if (!isRecord(server)) {
      report(path, "must be an object");
      return;
    }
    if (isNonEmptyString(server["name"])) {
      track(server["name"], `${path}.name`);
      names.add(server["name"]);
    } else {
      report(`${path}.name`, "must be a non-empty string");
    }
    const url = server["url"];
    const valid = typeof url === "string" && URL.canParse(url) && ["http:", "https:"].includes(new URL(url).protocol);
    if (!valid) report(`${path}.url`, "must be an http or https URL");
  });
  return names;
}

/** Collects named types (name → kind) and reports bad or duplicate names. */
function collectTypes(value: unknown, report: Report): Map<string, unknown> {
  const kinds = new Map<string, unknown>();
  const track = createDuplicateTracker("type", report);
  listAt(value, "types", report).forEach((namedType, index) => {
    if (!isRecord(namedType)) return;
    const name = namedType["name"];
    if (typeof name !== "string" || !IDENTIFIER.test(name)) {
      report(`types[${index}].name`, "must be an identifier");
      return;
    }
    track(name, `types[${index}].name`);
    if (!kinds.has(name)) kinds.set(name, isRecord(namedType["type"]) ? namedType["type"]["kind"] : undefined);
  });
  return kinds;
}

function checkTypes(value: unknown, context: TypeContext): void {
  if (!Array.isArray(value)) return;
  value.forEach((namedType: unknown, index) => {
    const path = `types[${index}]`;
    if (!isRecord(namedType)) {
      context.report(path, "must be an object");
      return;
    }
    checkTypeNode(namedType["type"], `${path}.type`, context);
    checkOptionalText(namedType, "doc", path, context.report);
    checkOptionalText(namedType, "deprecated", path, context.report);
  });
}

function checkParams(operation: Record<string, unknown>, path: string, context: TypeContext): void {
  const pathParams: { readonly name: string; readonly path: string }[] = [];
  const trackers = new Map(LOCATIONS.map((location) => [location, createDuplicateTracker(`${location} parameter`, context.report)]));

  listAt(operation["params"], `${path}.params`, context.report).forEach((param, index) => {
    const paramPath = `${path}.params[${index}]`;
    if (!isRecord(param)) {
      context.report(paramPath, "must be an object");
      return;
    }
    const name = param["name"];
    const location = param["in"];
    checkOneOf(location, LOCATIONS, `${paramPath}.in`, context.report);
    if (!isNonEmptyString(name)) context.report(`${paramPath}.name`, "must be a non-empty string");
    else trackers.get(location as ParamLocation)?.(name, `${paramPath}.name`);

    checkTypeNode(param["type"], `${paramPath}.type`, context);
    checkBoolean(param, "optional", paramPath, context.report);
    checkOptionalText(param, "doc", paramPath, context.report);
    if (location === "path" && isNonEmptyString(name)) {
      if (param["optional"] === true) context.report(`${paramPath}.optional`, "path parameters cannot be optional");
      pathParams.push({ name, path: paramPath });
    }
  });

  const route = operation["path"];
  if (typeof route !== "string") return;
  const placeholders = new Set([...route.matchAll(PLACEHOLDER)].map((match) => match[1] ?? ""));
  const declared = new Set(pathParams.map((param) => param.name));
  [...placeholders]
    .filter((name) => !declared.has(name))
    .forEach((name) => context.report(`${path}.path`, `{${name}} has no path parameter`));
  pathParams
    .filter((param) => !placeholders.has(param.name))
    .forEach((param) => context.report(param.path, `path parameter ${param.name} does not appear in the path`));
}

function checkErrors(value: unknown, path: string, context: TypeContext): void {
  const track = createDuplicateTracker("status", context.report);
  listAt(value, path, context.report).forEach((error, index) => {
    const errorPath = `${path}[${index}]`;
    if (!isRecord(error)) {
      context.report(errorPath, "must be an object");
      return;
    }
    const status = error["status"];
    const validStatus = typeof status === "number" && Number.isInteger(status) && status >= MIN_ERROR_STATUS && status <= MAX_ERROR_STATUS;
    if (validStatus) track(String(status), `${errorPath}.status`);
    else context.report(`${errorPath}.status`, `must be an integer from ${MIN_ERROR_STATUS} to ${MAX_ERROR_STATUS}`);
    if (typeof error["name"] !== "string" || !IDENTIFIER.test(error["name"])) context.report(`${errorPath}.name`, "must be an identifier");
    if ("type" in error) checkTypeNode(error["type"], `${errorPath}.type`, context);
  });
}

function checkMiddlewares(value: unknown, context: TypeContext): ReadonlySet<string> {
  const names = new Set<string>();
  const track = createDuplicateTracker("middleware", context.report);
  listAt(value, "middlewares", context.report).forEach((middleware, index) => {
    const path = `middlewares[${index}]`;
    if (!isRecord(middleware)) {
      context.report(path, "must be an object");
      return;
    }
    const name = middleware["name"];
    if (typeof name === "string" && IDENTIFIER.test(name)) {
      track(name, `${path}.name`);
      names.add(name);
    } else {
      context.report(`${path}.name`, "must be an identifier");
    }
    checkFields(middleware["config"], `${path}.config`, context);
    checkOptionalText(middleware, "doc", path, context.report);
  });
  return names;
}

/** Checks a `use` list: non-empty names that refer to declared middleware. */
function checkUse(value: unknown, path: string, known: ReadonlySet<string>, report: Report): void {
  checkNameList(value, path, report);
  if (!Array.isArray(value)) return;
  value.forEach((name: unknown, index) => {
    if (isNonEmptyString(name) && !known.has(name)) report(`${path}[${index}]`, `unknown middleware ${name}`);
  });
}

function checkOperation(operation: Record<string, unknown>, path: string, context: OperationContext): void {
  checkOneOf(operation["method"], METHODS, `${path}.method`, context.report);
  const route = operation["path"];
  if (typeof route !== "string" || !route.startsWith("/")) context.report(`${path}.path`, "must start with /");
  checkParams(operation, path, context);
  if ("body" in operation) checkTypeNode(operation["body"], `${path}.body`, context, { allowStream: true });
  if ("returns" in operation) checkTypeNode(operation["returns"], `${path}.returns`, context, { allowStream: true });
  checkErrors(operation["errors"], `${path}.errors`, context);
  checkOneOf(operation["stability"], STABILITIES, `${path}.stability`, context.report);
  checkUse(operation["use"], `${path}.use`, context.middlewares, context.report);
  checkOptionalText(operation, "doc", path, context.report);
  checkOptionalText(operation, "deprecated", path, context.report);
}

function checkOperations(value: unknown, context: OperationContext): void {
  const track = createDuplicateTracker("operation", context.report);
  listAt(value, "operations", context.report).forEach((operation, index) => {
    const path = `operations[${index}]`;
    if (!isRecord(operation)) {
      context.report(path, "must be an object");
      return;
    }
    const name = operation["name"];
    if (typeof name === "string" && IDENTIFIER.test(name)) track(name, `${path}.name`);
    else context.report(`${path}.name`, "must be an identifier");
    checkOperation(operation, path, context);
  });
}

export function validateIr(value: unknown): string[] {
  if (!isRecord(value)) return ["$: must be an object"];

  const issues: string[] = [];
  const report: Report = (path, message) => {
    issues.push(`${path}: ${message}`);
  };

  if (value["irVersion"] !== 0) report("irVersion", "must be 0");
  if (typeof value["name"] !== "string" || !IDENTIFIER.test(value["name"])) report("name", "must be an identifier");
  checkOptionalText(value, "doc", "", report);

  const servers = checkServers(value["servers"], report);
  const defaultServer = value["defaultServer"];
  if (typeof defaultServer !== "string" || !servers.has(defaultServer)) report("defaultServer", `unknown server ${String(defaultServer)}`);
  const typeContext: TypeContext = { report, kinds: collectTypes(value["types"], report) };
  const context: OperationContext = { ...typeContext, middlewares: checkMiddlewares(value["middlewares"], typeContext) };
  checkUse(value["use"], "use", context.middlewares, report);
  checkTypes(value["types"], context);
  checkOperations(value["operations"], context);

  return issues.sort();
}
