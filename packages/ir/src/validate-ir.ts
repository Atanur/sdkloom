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
import type { HttpMethod, NamedType, ParamLocation, Stability } from "./ir.ts";
import { infiniteTypes } from "./recursion.ts";
import { checkMiddlewareAuth, checkOperationAuth, type AuthContext } from "./validate-auth.ts";
import { checkOperationHttp } from "./validate-http.ts";
import { checkFields, checkTypeNode, type TypeContext } from "./validate-types.ts";

interface OperationContext extends TypeContext {
  /** Names of declared middleware. */
  readonly middlewares: ReadonlySet<string>;
  readonly auth: AuthContext;
}

const METHODS: readonly HttpMethod[] = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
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

/** Named type → its type node, for checks that look inside a referenced type. */
function typeNodes(value: unknown): ReadonlyMap<string, unknown> {
  if (!Array.isArray(value)) return new Map();
  return new Map(value.filter(isRecord).filter((named) => typeof named["name"] === "string").map((named) => [named["name"] as string, named["type"]]));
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

/** A type that refers to itself must leave a way out (an optional, nullable, list or map field), or no value could be written. */
function checkFiniteTypes(value: unknown, report: Report): void {
  if (!Array.isArray(value)) return;
  const types = value as readonly NamedType[];
  infiniteTypes(types).forEach((name) => {
    const index = types.findIndex((named) => named.name === name);
    report(`types[${index}]`, `${name} refers to itself through required fields only, so no finite value has this type; make one of them optional, nullable or a list`);
  });
}

function checkParams(operation: Record<string, unknown>, path: string, context: TypeContext): void {
  const pathParams: { readonly name: string; readonly wire: string; readonly path: string; readonly type: unknown }[] = [];
  // The first parameter of a location sent under each name; only clashes that involve a wire name are reported here (plain duplicates have their own message).
  const sentAs = new Map<string, { readonly name: string; readonly renamed: boolean }>();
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
    const renamed = "wire" in param;
    if (renamed && !isNonEmptyString(param["wire"])) context.report(`${paramPath}.wire`, "must be a non-empty string");
    const wire = isNonEmptyString(param["wire"]) ? param["wire"] : name;
    if (location === "path" && renamed && isNonEmptyString(wire) && /[{}]|^\+/.test(wire)) context.report(`${paramPath}.wire`, "cannot contain braces or start with +");
    if (isNonEmptyString(name) && isNonEmptyString(wire) && isNonEmptyString(location)) {
      // A header name is case-insensitive.
      const key = `${location}:${location === "header" ? wire.toLowerCase() : wire}`;
      const owner = sentAs.get(key);
      if (owner === undefined) sentAs.set(key, { name, renamed });
      else if (renamed || owner.renamed) context.report(`${paramPath}.${renamed ? "wire" : "name"}`, `${location} parameter name ${wire} is already used by ${owner.name}`);
    }

    checkTypeNode(param["type"], `${paramPath}.type`, context);
    if (isRecord(param["type"]) && param["type"]["kind"] === "primitive" && ["unknown", "bytes"].includes(String(param["type"]["name"]))) {
      context.report(`${paramPath}.type`, `a parameter cannot be ${String(param["type"]["name"])}`);
    }
    checkBoolean(param, "optional", paramPath, context.report);
    checkOptionalText(param, "doc", paramPath, context.report);
    if (location === "path" && isNonEmptyString(name)) {
      if (param["optional"] === true) context.report(`${paramPath}.optional`, "path parameters cannot be optional");
      pathParams.push({ name, wire: isNonEmptyString(param["wire"]) ? param["wire"] : name, path: paramPath, type: param["type"] });
    }
  });

  const route = operation["path"];
  if (typeof route !== "string") return;
  // {+name}: RFC 6570 reserved expansion (limited to "/"), for a string that may span path segments.
  const found = [...route.matchAll(PLACEHOLDER)].map((match) => match[1] ?? "");
  const reserved = new Set(found.filter((name) => name.startsWith("+")).map((name) => name.slice(1)));
  const placeholders = new Set(found.map((name) => name.replace(/^\+/, "")));
  // The path template names a parameter by its wire name, the name it is sent under.
  pathParams
    .filter((param) => reserved.has(param.wire))
    .filter((param) => !(isRecord(param.type) && param.type["kind"] === "primitive" && param.type["name"] === "string"))
    .forEach((param) => context.report(param.path, `{+${param.wire}} spans path segments, so ${param.name} must be a string`));
  const declared = new Set(pathParams.map((param) => param.wire));
  [...placeholders]
    .filter((name) => !declared.has(name))
    .forEach((name) => context.report(`${path}.path`, `{${name}} has no path parameter`));
  pathParams
    .filter((param) => !placeholders.has(param.wire))
    .forEach((param) => context.report(param.path, `path parameter ${param.name} does not appear in the path${param.wire === param.name ? "" : ` (as {${param.wire}})`}`));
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
  if ("body" in operation) checkTypeNode(operation["body"], `${path}.body`, context, { allowStream: true, allowMultipart: true, allowOneOf: true });
  if ("returns" in operation) checkTypeNode(operation["returns"], `${path}.returns`, context, { allowStream: true, allowOneOf: true });
  if ("returnsNullable" in operation) checkNullableResult(operation, path, context.report);
  if ("events" in operation) {
    checkTypeNode(operation["events"], `${path}.events`, context);
    if ("returns" in operation) context.report(`${path}.events`, "an operation returns either a result or events, not both");
    if ("paginate" in operation) context.report(`${path}.events`, "an event stream cannot be paginated");
  }
  checkErrors(operation["errors"], `${path}.errors`, context);
  checkOneOf(operation["stability"], STABILITIES, `${path}.stability`, context.report);
  checkUse(operation["use"], `${path}.use`, context.middlewares, context.report);
  checkOperationAuth(operation, path, context.middlewares, context.auth, context.report);
  checkOptionalText(operation, "doc", path, context.report);
  checkOptionalText(operation, "deprecated", path, context.report);
}

/** returnsNullable: a boolean on an operation with a JSON result (a stream, bytes or multipart result, pagination and waiting read the result as a value). */
function checkNullableResult(operation: Record<string, unknown>, path: string, report: Report): void {
  const at = `${path}.returnsNullable`;
  if (typeof operation["returnsNullable"] !== "boolean") {
    report(at, "must be a boolean");
    return;
  }
  if (operation["returnsNullable"] !== true) return;
  const returns = operation["returns"];
  if (!("returns" in operation)) report(at, "needs a result (returns)");
  else if (isRecord(returns) && returns["kind"] === "primitive" && ["stream", "bytes", "multipart"].includes(String(returns["name"]))) report(at, "a stream, bytes or multipart result cannot be null");
  if ("paginate" in operation) report(at, "a paginated operation cannot return null");
  if ("wait" in operation) report(at, "an operation that is waited for cannot return null");
}

type Fields = readonly Record<string, unknown>[];

/** The fields of a named object type, or undefined. */
function objectFields(types: unknown, name: unknown): Fields | undefined {
  if (!Array.isArray(types)) return undefined;
  const named: unknown = types.find((entry: unknown) => isRecord(entry) && entry["name"] === name);
  if (!isRecord(named) || !isRecord(named["type"]) || named["type"]["kind"] !== "object") return undefined;
  const fields = named["type"]["fields"];
  return Array.isArray(fields) ? fields.filter(isRecord) : undefined;
}

function isPrimitive(field: Record<string, unknown> | undefined, name: string): boolean {
  const type = field?.["type"];
  return isRecord(type) && type["kind"] === "primitive" && type["name"] === name;
}

/** paginate: the result is a model with a list field of items, and the chaining parameter is an optional query parameter. */
function checkPagination(operation: Record<string, unknown>, path: string, types: unknown, report: Report): void {
  const at = `${path}.paginate`;
  const paginate = operation["paginate"];
  if (!isRecord(paginate)) {
    report(at, "must be an object");
    return;
  }
  checkOneOf(paginate["kind"], ["cursor", "after", "offset", "link"], `${at}.kind`, report);
  const returns = operation["returns"];
  if (paginate["kind"] === "link" && !("items" in paginate)) {
    if (!isRecord(returns) || returns["kind"] !== "list") report(at, "without items, a Link-header paginated operation must return a list");
    return;
  }
  const fields = isRecord(returns) && returns["kind"] === "ref" ? objectFields(types, returns["name"]) : undefined;
  if (fields === undefined) {
    report(at, "needs an operation that returns a model (one page)");
    return;
  }
  const field = (name: unknown): Record<string, unknown> | undefined => fields.find((entry) => entry["name"] === name);
  const items = field(paginate["items"]);
  if (items === undefined || !isRecord(items["type"]) || items["type"]["kind"] !== "list" || items["optional"] === true || items["nullable"] === true) {
    report(`${at}.items`, "must name a required list field of the page");
  }
  const params = Array.isArray(operation["params"]) ? operation["params"].filter(isRecord) : [];
  const queryParam = (name: unknown, type: string): boolean => params.some((param) => param["name"] === name && param["in"] === "query" && isPrimitive(param, type));
  if (paginate["kind"] === "cursor") {
    if (!isPrimitive(field(paginate["next"]), "string")) report(`${at}.next`, "must name a string field of the page");
    if (paginate["in"] === "body") checkBodyCursor(operation, paginate, at, types, report);
    else if ("in" in paginate) report(`${at}.in`, 'must be "body" or absent');
    else if (!queryParam(paginate["param"], "string")) report(`${at}.param`, "must name a string query parameter");
  }
  if (paginate["kind"] === "after") {
    const more = field(paginate["more"]);
    if (!isPrimitive(more, "bool") || more?.["optional"] === true || more?.["nullable"] === true) report(`${at}.more`, "must name a required bool field of the page");
    if (!queryParam(paginate["param"], "string")) report(`${at}.param`, "must name a string query parameter");
    checkAfterId(paginate, at, items, types, report);
  }
  if (paginate["kind"] === "offset") {
    if (!queryParam(paginate["param"], "int")) report(`${at}.param`, "must name an int query parameter");
    if ("limit" in paginate && !queryParam(paginate["limit"], "int")) report(`${at}.limit`, "must name an int query parameter");
  }
  const chained = paginate["in"] === "body" ? undefined : params.find((param) => param["name"] === paginate["param"]);
  if (chained !== undefined && chained["optional"] !== true) report(`${at}.param`, "must be optional: the first page is fetched without it");
}

/**
 * cursor in the body: `param` is a dotted path of field names through the request body (a model). Every field but the
 * last is a required, non-nullable model (it must exist to be copied with the cursor set); the last is an optional
 * string field, so the first page is requested without it.
 */
function checkBodyCursor(operation: Record<string, unknown>, paginate: Record<string, unknown>, at: string, types: unknown, report: Report): void {
  const body = operation["body"];
  const route = typeof paginate["param"] === "string" && paginate["param"] !== "" ? paginate["param"].split(".") : undefined;
  if (route === undefined) {
    report(`${at}.param`, "must be the dotted path of a body field");
    return;
  }
  let fields: Fields | undefined = isRecord(body) && body["kind"] === "ref" ? objectFields(types, body["name"]) : undefined;
  if (fields === undefined) {
    report(at, "a cursor in the body needs an operation whose body is a model");
    return;
  }
  for (const [index, name] of route.entries()) {
    const found: Record<string, unknown> | undefined = fields.find((entry) => entry["name"] === name);
    if (found === undefined) {
      report(`${at}.param`, `${route.slice(0, index + 1).join(".")} is not a field of the request body`);
      return;
    }
    if (index === route.length - 1) {
      if (!isPrimitive(found, "string") || found["optional"] !== true) report(`${at}.param`, "must name an optional string field of the request body");
      return;
    }
    const type: unknown = found["type"];
    fields = isRecord(type) && type["kind"] === "ref" && found["optional"] !== true && found["nullable"] !== true ? objectFields(types, type["name"]) : undefined;
    if (fields === undefined) {
      report(`${at}.param`, `${route.slice(0, index + 1).join(".")} must be a required model field, to hold the cursor`);
      return;
    }
  }
}

/** after: the items are models, and `id` names a required string field of the item model (the next page's cursor). */
function checkAfterId(paginate: Record<string, unknown>, at: string, items: Record<string, unknown> | undefined, types: unknown, report: Report): void {
  const list = items?.["type"];
  const item = isRecord(list) ? list["item"] : undefined;
  const fields = isRecord(item) && item["kind"] === "ref" ? objectFields(types, item["name"]) : undefined;
  if (fields === undefined) {
    report(`${at}.items`, "must be a list of models: the next page starts after the last item's id");
    return;
  }
  const id = fields.find((entry) => entry["name"] === paginate["id"]);
  if (!isPrimitive(id, "string") || id?.["optional"] === true || id?.["nullable"] === true) report(`${at}.id`, "must name a required string field of the item model");
}

/** wait: poll names an operation that returns the same model; one of its path parameters is the id read from the result. */
function checkWait(operation: Record<string, unknown>, path: string, operations: readonly unknown[], types: unknown, report: Report): void {
  const at = `${path}.wait`;
  const wait = operation["wait"];
  if (!isRecord(wait)) {
    report(at, "must be an object");
    return;
  }
  const poll = operations.find((candidate) => isRecord(candidate) && candidate["name"] === wait["poll"]);
  if (!isRecord(poll)) {
    report(`${at}.poll`, "must name an operation");
    return;
  }
  const returns = operation["returns"];
  if (!isRecord(returns) || returns["kind"] !== "ref" || JSON.stringify(returns) !== JSON.stringify(poll["returns"])) {
    report(`${at}.poll`, "must return the same model as the operation it waits for");
    return;
  }
  if (poll["returnsNullable"] === true) {
    report(`${at}.poll`, "must not return null");
    return;
  }
  const fields = objectFields(types, returns["name"]) ?? [];
  const field = (name: unknown): Record<string, unknown> | undefined => fields.find((entry) => entry["name"] === name && entry["optional"] !== true && entry["nullable"] !== true);
  const text = (entry: Record<string, unknown> | undefined): boolean => isPrimitive(entry, "string") || (isRecord(entry?.["type"]) && entry["type"]["kind"] === "enum");
  const from = field(wait["from"]);
  if (!text(from) && !isPrimitive(from, "int")) report(`${at}.from`, "must name a required string or int field of the result");
  if (!text(field(wait["field"]))) report(`${at}.field`, "must name a required string or enum field of the result");
  checkPollParams(operation, poll, wait, from, at, report);
  const done = wait["done"];
  if (!Array.isArray(done) || done.length === 0 || !done.every(isNonEmptyString)) report(`${at}.done`, "must list the field values that mean the work is finished");
  for (const name of ["intervalMs", "timeoutMs"]) {
    const ms = wait[name];
    if (typeof ms !== "number" || !Number.isInteger(ms) || ms <= 0) report(`${at}.${name}`, "must be a positive integer");
  }
}

/**
 * wait.param is a required path parameter of the poll operation, of the type of the field `from` (string or int). Any
 * other required parameter of the poll operation is taken from the operation's own arguments, so the operation must have
 * it too: same name, location and type, and required.
 */
function checkPollParams(operation: Record<string, unknown>, poll: Record<string, unknown>, wait: Record<string, unknown>, from: Record<string, unknown> | undefined, at: string, report: Report): void {
  const pollParams = Array.isArray(poll["params"]) ? poll["params"].filter(isRecord) : [];
  const own = Array.isArray(operation["params"]) ? operation["params"].filter(isRecord) : [];
  const id = pollParams.find((param) => param["name"] === wait["param"]);
  if (id === undefined || id["in"] !== "path" || id["optional"] === true) report(`${at}.param`, `must be a required path parameter of ${String(wait["poll"])}`);
  else if (!isPrimitive(id, "string") && !isPrimitive(id, "int")) report(`${at}.param`, "must be a string or int parameter");
  else if (from !== undefined && isPrimitive(id, "int") !== isPrimitive(from, "int")) report(`${at}.param`, `has a different type than field ${String(wait["from"])} of the result`);
  for (const param of pollParams) {
    if (param === id || param["optional"] === true) continue;
    const match = own.find((entry) => entry["name"] === param["name"]);
    const same = match !== undefined && match["in"] === param["in"] && match["optional"] !== true && JSON.stringify(match["type"]) === JSON.stringify(param["type"]);
    if (!same) report(`${at}.param`, `${String(wait["poll"])} also needs required parameter ${String(param["name"])}, which the operation must have too, with the same location and type`);
  }
}

/** apiVersions: a lower-case header and distinct versions, oldest first; every operation's since is one of them. */
function checkApiVersions(ir: Record<string, unknown>, report: Report): void {
  const versions = ir["apiVersions"];
  const known = new Set<unknown>();
  if (versions !== undefined) {
    if (!isRecord(versions)) {
      report("apiVersions", "must be an object");
      return;
    }
    if (typeof versions["header"] !== "string" || !HEADER_NAME.test(versions["header"])) report("apiVersions.header", "must be a lower-case header name");
    const values = versions["values"];
    if (!Array.isArray(values) || values.length === 0 || !values.every(isNonEmptyString)) report("apiVersions.values", "must list the versions, oldest first");
    else {
      values.forEach((value) => {
        if (known.has(value)) report("apiVersions.values", `${String(value)} is listed twice`);
        known.add(value);
      });
    }
  }
  listAt(ir["operations"], "operations", () => {}).forEach((operation, index) => {
    if (!isRecord(operation) || !("since" in operation)) return;
    if (versions === undefined) report(`operations[${index}].since`, "needs apiVersions");
    else if (!known.has(operation["since"])) report(`operations[${index}].since`, "must be one of apiVersions.values");
  });
}

function checkOperations(value: unknown, context: OperationContext, types: unknown): void {
  const track = createDuplicateTracker("operation", context.report);
  const names = new Set(listAt(value, "operations", () => {}).map((operation) => (isRecord(operation) ? operation["name"] : undefined)));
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
    checkOperationHttp(operation, path, types, context);
    if ("wait" in operation) {
      checkWait(operation, path, Array.isArray(value) ? value : [], types, context.report);
      // SDKs add <name>AndWait.
      if (names.has(`${String(name)}AndWait`)) context.report(`${path}.wait`, `${String(name)}AndWait would clash with the operation of that name`);
    }
    if ("paginate" in operation) {
      checkPagination(operation, path, types, context.report);
      // SDKs add <name>All, the iterator over every item.
      if (names.has(`${String(name)}All`)) context.report(`${path}.paginate`, `the iterator ${String(name)}All would clash with the operation of that name`);
    }
  });
}

const HEADER_NAME = /^[a-z0-9!#$%&'*+.^_`|~-]+$/;

const COMPOSITE_KEY = /^[A-Za-z0-9_-]+$/;

function checkComposite(signature: Record<string, unknown>, path: string, report: Report): boolean {
  if (!("composite" in signature)) return false;
  const composite = signature["composite"];
  if (!isRecord(composite)) {
    report(`${path}.composite`, "must be an object");
    return true;
  }
  const separator = composite["separator"];
  if (typeof separator !== "string" || separator === "" || separator.includes("=")) report(`${path}.composite.separator`, 'must be a non-empty string without "="');
  const key = composite["signatureKey"];
  if (typeof key !== "string" || !COMPOSITE_KEY.test(key)) report(`${path}.composite.signatureKey`, "must be a parameter name (letters, digits, - and _)");
  for (const unused of ["separator", "prefix"]) {
    if (unused in signature) report(`${path}.${unused}`, "does not apply to a composite signature header");
  }
  return true;
}

function checkTimestamp(signature: Record<string, unknown>, composite: boolean, path: string, report: Report): void {
  const timestamp = signature["timestamp"];
  if (!isRecord(timestamp)) {
    report(`${path}.timestamp`, "must be an object");
    return;
  }
  const { header, key } = timestamp;
  if (composite) {
    if (typeof key !== "string" || !COMPOSITE_KEY.test(key)) report(`${path}.timestamp.key`, "must be the name of a parameter of the composite header");
    if (header !== undefined) report(`${path}.timestamp.header`, "a composite signature header carries its timestamp as a parameter: use key");
  } else {
    if (typeof header !== "string" || !HEADER_NAME.test(header)) report(`${path}.timestamp.header`, "must be a lower-case header name");
    if (key !== undefined) report(`${path}.timestamp.key`, "only applies to a composite signature header");
  }
  const tolerance = timestamp["toleranceSeconds"];
  if (typeof tolerance !== "number" || !Number.isInteger(tolerance) || tolerance <= 0) report(`${path}.timestamp.toleranceSeconds`, "must be a positive integer");
}

function checkSignature(signature: unknown, path: string, report: Report): void {
  if (!isRecord(signature)) {
    report(path, "must be an object");
    return;
  }
  checkOneOf(signature["kind"], ["hmac"], `${path}.kind`, report);
  checkOneOf(signature["algorithm"], ["sha1", "sha256", "sha512"], `${path}.algorithm`, report);
  checkOneOf(signature["encoding"], ["hex", "base64"], `${path}.encoding`, report);
  checkOneOf(signature["secret"], ["text", "base64"], `${path}.secret`, report);
  const header = signature["header"];
  if (typeof header !== "string" || !HEADER_NAME.test(header)) report(`${path}.header`, "must be a lower-case header name");
  for (const key of ["prefix", "separator", "secretPrefix"]) {
    if (key in signature && typeof signature[key] !== "string") report(`${path}.${key}`, "must be a string");
  }
  const composite = checkComposite(signature, path, report);
  const signed = signature["signed"];
  if (typeof signed !== "string" || !signed.includes("{body}")) {
    report(`${path}.signed`, "must include {body}");
  } else {
    for (const match of signed.matchAll(/\{([^{}]*)\}/g)) {
      const name = match[1] ?? "";
      if (name.startsWith("@")) {
        if (!composite) report(`${path}.signed`, `{${name}} needs a composite signature header`);
        else if (!COMPOSITE_KEY.test(name.slice(1))) report(`${path}.signed`, `{${name}} is not {@parameter}`);
      } else if (name !== "body" && !HEADER_NAME.test(name)) report(`${path}.signed`, `{${name}} is not {body}, {@parameter} or a lower-case header name`);
    }
  }
  if ("timestamp" in signature) checkTimestamp(signature, composite, path, report);
}

function checkWebhooks(value: unknown, context: OperationContext): void {
  if (value === undefined) return;
  const track = createDuplicateTracker("webhook", context.report);
  listAt(value, "webhooks", context.report).forEach((hook, index) => {
    const path = `webhooks[${index}]`;
    if (!isRecord(hook)) {
      context.report(path, "must be an object");
      return;
    }
    const name = hook["name"];
    if (typeof name === "string" && IDENTIFIER.test(name)) track(name, `${path}.name`);
    else context.report(`${path}.name`, "must be an identifier");
    checkTypeNode(hook["payload"], `${path}.payload`, context);
    checkSignature(hook["signature"], `${path}.signature`, context.report);
    checkOptionalText(hook, "doc", path, context.report);
  });
}

const LOGIC_TYPES: ReadonlySet<string> = new Set(["int", "number", "string", "bool"]);

function isLogicType(node: unknown): boolean {
  return isRecord(node) && node["kind"] === "primitive" && typeof node["name"] === "string" && LOGIC_TYPES.has(node["name"]);
}

/** Names generated SDKs already use next to the logic functions (Python modules, Go constructors, runtime exports). */
const RESERVED_LOGIC_NAMES = ["client", "newclient", "models", "errors", "entry", "logic", "middleware", "webhooks", "testing", "runtime", "servers", "options", "apierror", "transporterror", "decodeerror"];

/** A name as every target spells it: feeCents, fee_cents and FeeCents are one name. */
const spelled = (name: string): string => name.toLowerCase().replace(/_/g, "");

/** Logic functions: identifiers, required int/number/string/bool inputs and such a result. */
function checkLogic(value: unknown, context: OperationContext, root: Readonly<Record<string, unknown>>): void {
  if (value === undefined) return;
  const named = (key: string): string[] => (Array.isArray(root[key]) ? (root[key] as unknown[]).flatMap((entry) => (isRecord(entry) && typeof entry["name"] === "string" ? [entry["name"]] : [])) : []);
  const taken = new Map<string, string>([
    ...RESERVED_LOGIC_NAMES.map((name): [string, string] => [name, "a name the generated SDKs use"]),
    [spelled(`${String(root["name"])}client`), "the client"],
    ...named("types").map((name): [string, string] => [spelled(name), `type ${name}`]),
    ...named("middlewares").map((name): [string, string] => [spelled(name), `middleware ${name}`]),
    ...named("operations").map((name): [string, string] => [spelled(name), `operation ${name}`]),
    ...named("webhooks").map((name): [string, string] => [spelled(name), `webhook ${name}`]),
  ]);
  const track = createDuplicateTracker("logic function", context.report);
  listAt(value, "logic", context.report).forEach((entry, index) => {
    const path = `logic[${index}]`;
    if (!isRecord(entry)) {
      context.report(path, "must be an object");
      return;
    }
    const name = entry["name"];
    if (typeof name === "string" && IDENTIFIER.test(name)) track(name, `${path}.name`);
    else context.report(`${path}.name`, "must be an identifier");
    const clash = typeof name === "string" ? taken.get(spelled(name)) : undefined;
    if (clash !== undefined) context.report(`${path}.name`, `${String(name)} would clash with ${clash} in some languages; rename the logic function`);
    checkFields(entry["input"], `${path}.input`, context);
    listAt(entry["input"], `${path}.input`, () => undefined).forEach((field, fieldIndex) => {
      if (!isRecord(field)) return;
      if (field["optional"] === true || field["nullable"] === true || !isLogicType(field["type"])) {
        context.report(`${path}.input[${fieldIndex}]`, "a logic input is a required int, number, string or bool");
      }
    });
    if (!isLogicType(entry["returns"])) context.report(`${path}.returns`, "a logic function returns an int, number, string or bool");
    checkOptionalText(entry, "doc", path, context.report);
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
  const typeContext: TypeContext = { report, kinds: collectTypes(value["types"], report), types: typeNodes(value["types"]) };
  const context: OperationContext = {
    ...typeContext,
    middlewares: checkMiddlewares(value["middlewares"], typeContext),
    auth: checkMiddlewareAuth(value["middlewares"], value["use"], report),
  };
  checkUse(value["use"], "use", context.middlewares, report);
  const before = issues.length;
  checkTypes(value["types"], context);
  // Only types that are otherwise valid can be followed through their references.
  if (issues.length === before) checkFiniteTypes(value["types"], report);
  checkOperations(value["operations"], context, value["types"]);
  checkWebhooks(value["webhooks"], context);
  checkLogic(value["logic"], context, value);
  checkApiVersions(value, context.report);

  return issues.sort();
}
