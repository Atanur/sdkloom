// An OpenAPI 3.0/3.1 document (JSON) as an sdkloom definition: the TypeScript source of sdk/index.ts.

import { acknowledge, Diagnostics, type Diagnostic } from "./diagnostics.ts";
import { camel, commentText, key, parameterName, pascal, str, unique } from "./names.ts";
import { EMPTY_SELECTION, mergeSelections, OpenApiError, parseOverlay, prepare, type Overlay, type Selection } from "./prepare.ts";
import { isRecord, Schemas, type Json, type Schema } from "./schemas.ts";

export { OpenApiError };

export interface ImportOptions {
  /** An overlay (parsed JSON, see ./prepare.ts) applied to the document: renames, docs, exclusions, a default subset. */
  readonly overlay?: unknown;
  /** Operations to keep, added to the overlay's own selection; without any selection every operation is kept. */
  readonly select?: Partial<Selection>;
}

/** How much of the document the definition covers. */
export interface ImportSummary {
  readonly operations: { readonly total: number; readonly selected: number };
  /** Component schemas of the document, and the models and unions the definition declares (only those the kept operations use). */
  readonly models: { readonly total: number; readonly declared: number };
  /** Overlay entries that matched something in the document. */
  readonly overlayApplied: number;
}

export interface ImportResult {
  /** The definition, ready to save as sdk/index.ts. */
  readonly source: string;
  /** What could not be carried over exactly, e.g. a recursive schema or a cookie parameter. */
  readonly warnings: readonly string[];
  /** The same, machine-readable: a code, where, whether it is lossy, a fix, and the source fragment. */
  readonly diagnostics: readonly Diagnostic[];
  readonly summary: ImportSummary;
}

/** What a definition may use from @sdkloom/core; only the used ones are imported. */
const CORE_NAMES = ["del", "get", "head", "model", "options", "part", "patch", "post", "put", "sdk", "t", "union"] as const;

/** Parameters are strings, numbers, booleans, enums, dates and uuids, or lists of them: never null, bytes or unknown. */
const PARAMETER = { nulls: "drop", scalars: "param" } as const;

const METHODS: Readonly<Record<string, string>> = { get: "get", post: "post", put: "put", patch: "patch", delete: "del", head: "head", options: "options" };

/** One parameter as the definition has it: where it goes, the name it is sent under, its type as code. */
interface ParameterEntry {
  readonly group: string;
  readonly wire: string;
  readonly type: string;
  readonly required: boolean;
}

const ERROR_NAMES: Readonly<Record<string, string>> = {
  "400": "BadRequest",
  "401": "Unauthorized",
  "403": "Forbidden",
  "404": "NotFound",
  "405": "MethodNotAllowed",
  "409": "Conflict",
  "410": "Gone",
  "412": "PreconditionFailed",
  "413": "PayloadTooLarge",
  "415": "UnsupportedMediaType",
  "422": "UnprocessableEntity",
  "429": "TooManyRequests",
  "500": "InternalServerError",
  "502": "BadGateway",
  "503": "ServiceUnavailable",
  "504": "GatewayTimeout",
};

/** Follows a local $ref such as #/components/parameters/Limit. */
function resolve(document: Schema, value: Json | undefined): Schema | undefined {
  if (!isRecord(value)) return undefined;
  const ref = value["$ref"];
  if (typeof ref !== "string") return value;
  if (!ref.startsWith("#/")) return undefined;
  let current: Json | undefined = document;
  for (const part of ref.slice(2).split("/")) current = isRecord(current) ? current[part.replace(/~1/g, "/").replace(/~0/g, "~")] : undefined;
  return isRecord(current) ? current : undefined;
}

function text(value: Json | undefined): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/** A server URL with its {variables} set to their defaults. */
function serverUrl(server: Schema): string {
  const variables = isRecord(server["variables"]) ? server["variables"] : {};
  return String(server["url"]).replace(/\{([^}]+)\}/g, (match, name: string) => {
    const variable = variables[name];
    return isRecord(variable) && typeof variable["default"] === "string" ? variable["default"] : match;
  });
}

/** Whether a response describes a JSON body (a schema under a JSON media type). */
function hasJsonBody(document: Schema, response: Json | undefined): boolean {
  const content = resolve(document, response)?.["content"];
  return isRecord(content) && Object.entries(content).some(([type, entry]) => /json/i.test(type) && isRecord(entry) && isRecord(entry["schema"]));
}

class Importer {
  readonly #document: Schema;
  readonly #schemas: Schemas;
  readonly #diagnostics: Diagnostics;
  readonly #operationNames = new Set<string>();

  constructor(document: Schema, diagnostics: Diagnostics, modelNames: ReadonlyMap<string, string>) {
    this.#document = document;
    this.#diagnostics = diagnostics;
    const components = isRecord(document["components"]) ? document["components"] : {};
    this.#schemas = new Schemas(isRecord(components["schemas"]) ? components["schemas"] : {}, diagnostics, modelNames);
  }

  /** How many component schemas the definition declares as models or unions. */
  get declared(): number {
    return this.#schemas.declarations.length;
  }

  #warn(code: Parameters<Diagnostics["add"]>[0], location: string, message: string, fragment?: Json): void {
    this.#diagnostics.add(code, location, message, fragment);
  }

  #servers(): string[] {
    const servers = Array.isArray(this.#document["servers"]) ? this.#document["servers"].filter(isRecord) : [];
    if (servers.length === 0) {
      this.#warn("no-servers", "servers", "no servers; added production at https://api.example.com, change it");
      return [`production: ${str("https://api.example.com")}`];
    }
    const taken = new Set<string>();
    return servers.map((server, index) => {
      const description = text(server["description"]);
      const name = unique(description === undefined ? (index === 0 ? "production" : `server${index + 1}`) : camel(description), taken);
      const raw = serverUrl(server);
      // OpenAPI allows a relative server URL; sdkloom needs an absolute base URL, so put it on a placeholder host.
      const url = /^https?:\/\//i.test(raw)
        ? raw
        : raw.startsWith("//")
          ? `https:${raw}`
          : `https://api.example.com${raw.startsWith("/") ? "" : "/"}${raw}`;
      if (url !== raw) this.#warn("relative-server", `servers.${name}`, `server ${name} is relative (${raw}); used ${url}, change the host`, server);
      return `${key(name)}: ${str(url)}`;
    });
  }

  /** The recipe that implements a security scheme, if one does. */
  #recipe(name: string): string | undefined {
    const components = isRecord(this.#document["components"]) ? this.#document["components"] : {};
    const schemes = isRecord(components["securitySchemes"]) ? components["securitySchemes"] : {};
    const scheme = resolve(this.#document, schemes[name]);
    if (scheme === undefined) return undefined;
    const flows = scheme["flows"];
    return scheme["type"] === "apiKey" && scheme["in"] === "header"
      ? "apiKeyHeader"
      : scheme["type"] === "http" && String(scheme["scheme"]).toLowerCase() === "bearer"
        ? "bearer"
        : scheme["type"] === "http" && String(scheme["scheme"]).toLowerCase() === "basic"
          ? "basic"
          : scheme["type"] === "oauth2" && isRecord(flows) && isRecord(flows["clientCredentials"])
            ? "oauthClientCredentials"
            : scheme["type"] === "oauth2" && isRecord(flows) && isRecord(flows["authorizationCode"])
              ? "oauthRefreshToken"
              : undefined;
  }

  /** Comments naming the recipe for each security scheme: sdkloom keeps authentication in middleware you own. */
  #security(): string[] {
    const components = isRecord(this.#document["components"]) ? this.#document["components"] : {};
    const schemes = isRecord(components["securitySchemes"]) ? components["securitySchemes"] : {};
    return Object.entries(schemes).flatMap(([name, value]) => {
      const scheme = resolve(this.#document, value);
      if (scheme === undefined) return [];
      const recipe = this.#recipe(name);
      if (recipe === undefined) {
        this.#warn("security-scheme-unsupported", `securitySchemes.${name}`, `security scheme ${commentText(name)} (${commentText(String(scheme["type"]))}) has no recipe; write a middleware for it`, scheme);
        return [];
      }
      const detail = recipe === "apiKeyHeader" ? ` with apiKeyHeader: ${str(String(scheme["name"]).toLowerCase())}` : "";
      return [`// Security scheme ${commentText(name)}: run \`sdkloom recipe add ${recipe}\` and add it to \`use\`${detail}.`];
    });
  }

  #operationName(operation: Schema, method: string, path: string): string {
    const id = text(operation["operationId"]);
    const base = id === undefined ? camel(`${method} ${path.replace(/\{([^}]+)\}/g, "by $1")}`) : camel(id);
    return unique(base, this.#operationNames);
  }

  /** `path: {…}, query: {…}, headers: {…}` from the path's and the operation's parameters (the operation's win). */
  #parameters(path: string, pathItem: Schema, operation: Schema, name: string): string[] {
    const byKey = new Map<string, Schema>();
    for (const list of [pathItem["parameters"], operation["parameters"]]) {
      if (!Array.isArray(list)) continue;
      for (const entry of list) {
        const parameter = resolve(this.#document, entry);
        if (parameter === undefined) {
          this.#warn("parameter-unresolved", name, `${name}: a parameter ${commentText(JSON.stringify(entry))} could not be resolved; left out`, entry);
          continue;
        }
        // Header names are case-insensitive: X-Id and x-id are one header.
        const paramName = parameter["in"] === "header" ? String(parameter["name"]).toLowerCase() : String(parameter["name"]);
        byKey.set(`${String(parameter["in"])}:${paramName}`, parameter);
      }
    }
    for (const [, template] of path.matchAll(/\{\+?([^}]+)\}/g)) {
      if (template !== undefined && !byKey.has(`path:${template}`)) {
        this.#warn("path-parameter-undeclared", name, `${name}: path parameter ${template} is not declared; added it as a string`);
        byKey.set(`path:${template}`, { name: template, in: "path", schema: { type: "string" } });
      }
    }
    const entries = this.#parameterEntries([...byKey.values()], name);
    const groups: Record<string, string[]> = { path: [], query: [], headers: [] };
    // Names in code: camelCase of a wire name with punctuation; a clash keeps the wire name itself.
    const taken = new Set<string>();
    for (const entry of entries) {
      if (parameterName(entry.wire) === entry.wire) taken.add(entry.wire);
    }
    for (const entry of entries) {
      const given = parameterName(entry.wire);
      const publicName = given === entry.wire || taken.has(given) ? entry.wire : given;
      taken.add(publicName);
      const sent = publicName === entry.wire ? entry.type : `t.wire(${str(entry.wire)}, ${entry.type})`;
      groups[entry.group]?.push(`${key(publicName)}: ${entry.required ? sent : `t.optional(${sent})`}`);
    }
    return Object.entries(groups)
      .filter(([, list]) => list.length > 0)
      .map(([group, list]) => `${group}: { ${list.join(", ")} }`);
  }

  /**
   * The parameters an operation takes, each as the one value (or list of values) sdkloom can send, or the string a
   * caller encodes when the document's schema or style asks for more than a query string or path carries here.
   */
  #parameterEntries(parameters: readonly Schema[], name: string): ParameterEntry[] {
    const entries: ParameterEntry[] = [];
    const claimed = new Set(parameters.map((parameter) => `${String(parameter["in"])}:${parameter["in"] === "header" ? String(parameter["name"]).toLowerCase() : String(parameter["name"])}`));
    for (const parameter of parameters) {
      const where = String(parameter["in"]);
      const paramName = String(parameter["name"]);
      if (where === "cookie") {
        this.#warn("cookie-parameter", name, `${name}: cookie parameter ${paramName} is not supported; left out`, parameter);
        continue;
      }
      const group = where === "header" ? "headers" : where;
      if (!["path", "query", "headers"].includes(group)) {
        this.#warn("parameter-unresolved", name, `${name}: parameter ${paramName} is in ${where}, which sdkloom does not know; left out`, parameter);
        continue;
      }
      const doc = text(parameter["description"]);
      const required = where === "path" || parameter["required"] === true;
      const wire = where === "header" ? paramName.toLowerCase() : paramName;
      const hint = `${pascal(name)}${pascal(paramName)}`;
      const schema = isRecord(parameter["schema"]) ? { ...parameter["schema"], ...(doc === undefined ? {} : { description: doc }) } : undefined;
      const style = typeof parameter["style"] === "string" ? parameter["style"] : where === "query" ? "form" : "simple";
      const explode = typeof parameter["explode"] === "boolean" ? parameter["explode"] : style === "form";
      const kind = schema === undefined ? "other" : this.#schemas.parameterKind(schema);
      const asString = (code: "parameter-type-approximated" | "parameter-style-unsupported", why: string): void => {
        this.#warn(code, name, `${name}: ${where} parameter ${paramName} ${why}; it is a string you encode yourself`, parameter);
        entries.push({ group, wire, type: `t.string(${doc === undefined ? "" : `{ doc: ${str(doc)} }`})`, required });
      };
      if (schema === undefined) {
        asString("parameter-type-approximated", "has no schema (it describes its content instead)");
      } else if (kind === "scalar" && where === "path" && (style === "matrix" || style === "label")) {
        asString("parameter-style-unsupported", `uses the ${style} style, which adds a prefix to the value`);
      } else if (kind === "scalar") {
        entries.push({ group, wire, type: this.#schemas.type(schema, hint, PARAMETER), required });
      } else if (kind === "list" && where === "query" && style === "form" && explode) {
        entries.push({ group, wire, type: this.#schemas.type(schema, hint, PARAMETER), required });
      } else if (kind === "list") {
        asString("parameter-style-unsupported", `is a list in the ${style} style${explode ? "" : " without explode"}, which is not one query parameter per item`);
      } else {
        const flat = where === "query" && (style === "deepObject" || (style === "form" && explode)) ? this.#schemas.flatObject(schema) : undefined;
        const wires = flat === undefined ? [] : Object.keys(flat.properties).map((property) => (style === "deepObject" ? `${paramName}[${property}]` : property));
        if (flat === undefined || wires.some((candidate) => claimed.has(`query:${candidate}`))) {
          asString("parameter-type-approximated", "is an object, a union or a nested list, which a query string or path does not carry here");
          continue;
        }
        wires.forEach((candidate) => claimed.add(`query:${candidate}`));
        this.#warn("parameter-expanded", name, `${name}: query parameter ${paramName} is an object sent as ${wires.length} query parameter${wires.length === 1 ? "" : "s"} (${wires.join(", ")})`);
        Object.entries(flat.properties).forEach(([property, propertySchema], index) => {
          entries.push({ group, wire: wires[index] ?? property, type: this.#schemas.type(propertySchema, `${hint}${pascal(property)}`, PARAMETER), required: required && flat.required.includes(property) });
        });
      }
    }
    return entries;
  }

  /** Parts of a typed multipart body: a `format: binary` string is a file, anything else a text field; a property that is not required is optional. */
  #multipart(content: Schema): string {
    const media = content["multipart/form-data"] ?? Object.entries(content).find(([type]) => type.toLowerCase() === "multipart/form-data")?.[1];
    const schema = isRecord(media) ? resolve(this.#document, media["schema"]) : undefined;
    const properties = schema !== undefined && isRecord(schema["properties"]) ? schema["properties"] : undefined;
    if (properties === undefined || Object.keys(properties).length === 0) return "body: t.multipart()";
    const required = Array.isArray(schema?.["required"]) ? schema["required"] : [];
    const encoding = isRecord(media) && isRecord(media["encoding"]) ? media["encoding"] : {};
    const parts = Object.entries(properties).map(([property, value]) => {
      const resolved = resolve(this.#document, value) ?? (isRecord(value) ? value : {});
      const file = resolved["format"] === "binary" || (resolved["type"] === "array" && isRecord(resolved["items"]) && resolved["items"]["format"] === "binary");
      const entry = encoding[property];
      const given = isRecord(entry) ? text(entry["contentType"]) : undefined;
      // A content type that names one concrete media type (not a list or a wildcard) is the file's default.
      const contentType = file && given !== undefined && /^[\w.+-]+\/[\w.+-]+$/.test(given) ? given : undefined;
      const options = [...(required.includes(property) ? [] : ["optional: true"]), ...(contentType === undefined ? [] : [`contentType: ${str(contentType)}`])];
      return `${key(property)}: part.${file ? "file" : "field"}(${options.length === 0 ? "" : `{ ${options.join(", ")} }`})`;
    });
    return `body: t.multipart({ ${parts.join(", ")} })`;
  }

  /** A form body sdkloom can send: an object whose properties are scalars, enums or arrays of them (nothing nested). */
  #flatForm(schema: unknown): boolean {
    const object = isRecord(schema) ? (resolve(this.#document, schema) ?? schema) : undefined;
    const properties = object !== undefined && isRecord(object["properties"]) ? object["properties"] : undefined;
    if (properties === undefined || Object.keys(object?.["allOf"] ?? {}).length > 0) return false;
    const scalar = (value: unknown): boolean => {
      const node = isRecord(value) ? (resolve(this.#document, value) ?? value) : undefined;
      const kinds = node === undefined ? [] : (Array.isArray(node["type"]) ? node["type"] : [node["type"]]).filter((kind) => kind !== "null");
      return kinds.length === 1 && ["string", "integer", "number", "boolean"].includes(String(kinds[0]));
    };
    return Object.values(properties).every((value) => {
      const node = isRecord(value) ? (resolve(this.#document, value) ?? value) : undefined;
      return node !== undefined && node["type"] === "array" ? scalar(node["items"]) : scalar(node);
    });
  }

  #body(operation: Schema, name: string): string[] {
    const body = resolve(this.#document, operation["requestBody"]);
    if (body === undefined) return [];
    const content = isRecord(body["content"]) ? body["content"] : {};
    const types = Object.keys(content);
    const json = types.find((type) => /^application\/([a-z.+-]*\+)?json/i.test(type));
    const request = { place: "body", nulls: "drop", direction: "request" } as const;
    if (json !== undefined) {
      const type = this.#schemas.type((content[json] as Schema)["schema"] ?? undefined, `${pascal(name)}Request`, request);
      // A custom JSON media type (merge-patch, JSON:API) is sent as the document names it.
      const essence = (json.split(";")[0] ?? json).trim().toLowerCase();
      return [`body: ${type}`, ...(essence === "application/json" ? [] : [`contentType: ${str(essence)}`])];
    }
    const form = types.find((type) => type.toLowerCase() === "application/x-www-form-urlencoded");
    if (form !== undefined && this.#flatForm((content[form] as Schema)["schema"])) {
      return [`form: ${this.#schemas.type((content[form] as Schema)["schema"] ?? undefined, `${pascal(name)}Request`, { ...request, scalars: "form" })}`];
    }
    if (types.some((type) => type.toLowerCase() === "multipart/form-data")) return [this.#multipart(content)];
    if (types.length > 0 && !types.some((type) => /octet-stream|^image\/|^audio\/|^video\/|^application\/pdf/i.test(type))) {
      this.#warn("body-raw-bytes", name, `${name}: a ${types.join(", ")} body is sent as raw bytes (t.bytes()); encode it yourself or use a middleware`, body);
    }
    return types.length > 0 ? ["body: t.bytes()"] : [];
  }

  /** `responseHeaders: {…}` from the success response's headers that are plain scalars; the rest are not typed. */
  #responseHeaders(response: Schema | undefined): string[] {
    const headers = response !== undefined && isRecord(response["headers"]) ? response["headers"] : {};
    const entries: string[] = [];
    for (const [wireName, value] of Object.entries(headers)) {
      const header = resolve(this.#document, value);
      const schema = header !== undefined && isRecord(header["schema"]) ? header["schema"] : undefined;
      const kind = schema === undefined ? undefined : text(schema["type"]);
      // Content-Type and Content-Length describe the body the SDK already reads; Link is read by pagination.
      if (kind === undefined || !["string", "integer", "number", "boolean"].includes(kind) || /^(content-type|content-length|link)$/i.test(wireName)) continue;
      const type = kind === "string" && schema?.["format"] === "date-time" ? "t.datetime()" : kind === "string" ? "t.string()" : kind === "integer" ? "t.int()" : kind === "number" ? "t.number()" : "t.bool()";
      const publicName = parameterName(wireName.toLowerCase());
      const sent = publicName === wireName ? type : `t.wire(${str(wireName)}, ${type})`;
      entries.push(`${key(publicName)}: ${header?.["required"] === true ? sent : `t.optional(${sent})`}`);
    }
    return entries.length === 0 ? [] : [`responseHeaders: { ${entries.join(", ")} }`];
  }

  /** returns or events from the first 2xx response, and errors from the 4xx and 5xx ones. */
  #responses(operation: Schema, name: string): string[] {
    const responses = isRecord(operation["responses"]) ? operation["responses"] : {};
    const parts: string[] = [];
    const explicit = Object.keys(responses)
      .filter((status) => /^2(\d\d|XX)$/i.test(status))
      .sort()[0];
    // An operation with no 2xx response at all (Petstore's createUser) answers on `default`: that is its result, not an error.
    const success = explicit ?? (hasJsonBody(this.#document, responses["default"]) ? "default" : undefined);
    const response = success === undefined ? undefined : resolve(this.#document, responses[success]);
    const content = response !== undefined && isRecord(response["content"]) ? response["content"] : {};
    const types = Object.keys(content);
    const json = types.find((type) => /^application\/([a-z.+-]*\+)?json/i.test(type));
    const forResponse = { place: "body", direction: "response" } as const;
    let optionalResult = false;
    if (types.some((type) => type.toLowerCase() === "text/event-stream")) {
      const stream = content["text/event-stream"];
      const itemSchema = isRecord(stream) ? stream["itemSchema"] : undefined;
      const properties = isRecord(itemSchema) ? itemSchema["properties"] : undefined;
      const data = isRecord(properties) ? properties["data"] : undefined;
      parts.push(`events: ${data === undefined ? "t.string()" : this.#schemas.type(data, `${pascal(name)}Event`, { ...forResponse, place: "event", nulls: "drop" })}`);
    } else if (json !== undefined) {
      const type = this.#schemas.type((content[json] as Schema)["schema"] ?? undefined, `${pascal(name)}Response`, { ...forResponse, nulls: "keep" });
      // Another 2xx with no content (204, or a 200 without a body) makes the result optional; a nullable result already reads an empty body as null.
      optionalResult = !type.startsWith("t.nullable(") && Object.entries(responses).some(([status, value]) => status !== success && /^2\d\d$/.test(status) && !hasContent(resolve(this.#document, value)));
      const essence = (json.split(";")[0] ?? json).trim().toLowerCase();
      parts.push(`returns: ${optionalResult ? `t.optional(${type})` : type}`);
      if (essence !== "application/json") parts.push(`accept: ${str(essence)}`);
    } else if (types.length > 0 && types.every((type) => /^text\/|[/+]xml\b/i.test(type))) {
      // A text response is read as text, with the media type the document names in Accept.
      const first = (types[0] ?? "text/plain").split(";")[0]?.trim().toLowerCase() ?? "text/plain";
      parts.push("returns: t.string()", `accept: ${str(first)}`);
    } else if (types.length > 0) {
      parts.push("returns: t.bytes()");
    }
    parts.push(...this.#responseHeaders(response));
    // default and 4XX/5XX have no status to name an error after; they reach the caller as the generic ApiError.
    const ranges = Object.keys(responses).filter((status) => status !== success && (status === "default" || /^[45]XX$/i.test(status)));
    const hasBody = (status: string): boolean => hasJsonBody(this.#document, responses[status]);
    for (const [code, group] of [["error-range-body-dropped", ranges.filter(hasBody)], ["error-range-generic", ranges.filter((status) => !hasBody(status))]] as const) {
      if (group.length === 0) continue;
      const verb = code === "error-range-generic" ? "cover statuses no error is named after; they are the generic ApiError" : "describe a JSON body that has no named error to type it; the caller gets the generic ApiError with the body untyped";
      this.#warn(code, name, `${name}: the ${group.join(", ")} response${group.length === 1 ? "" : "s"} ${group.length === 1 ? verb.replace(/^cover /, "covers ").replace(/^describe /, "describes ") : verb}`, Object.fromEntries(group.map((status) => [status, responses[status] ?? null])));
    }
    const absent = (status: string): boolean => /^2\d\d$/.test(status) && !hasContent(resolve(this.#document, responses[status]));
    const ignored = Object.entries(responses).filter(([status]) => status !== success && !/^[45]\d\d$/.test(status) && !ranges.includes(status) && !(optionalResult && absent(status)));
    if (ignored.length > 0) {
      this.#warn("response-ignored", name, `${name}: the ${ignored.map(([status]) => status).join(", ")} response${ignored.length === 1 ? " is" : "s are"} not used`, Object.fromEntries(ignored));
    }
    const errors = Object.entries(responses)
      .filter(([status]) => /^[45]\d\d$/.test(status))
      .map(([status, value]) => {
        const error = resolve(this.#document, value);
        const errorContent = error !== undefined && isRecord(error["content"]) ? error["content"] : {};
        const errorJson = Object.keys(errorContent).find((type) => /json/i.test(type));
        const entry = errorJson === undefined ? undefined : errorContent[errorJson];
        const schema = isRecord(entry) ? entry["schema"] : undefined;
        const errorName = str(ERROR_NAMES[status] ?? `Http${status}`);
        return `${status}: ${schema === undefined || schema === null ? errorName : `{ name: ${errorName}, type: ${this.#schemas.type(schema, `${pascal(name)}Error${status}`, { ...forResponse, place: "error", nulls: "drop" })} }`}`;
      });
    if (errors.length > 0) parts.push(`errors: { ${errors.join(", ")} }`);
    return parts;
  }

  #operations(): string[] {
    const paths = isRecord(this.#document["paths"]) ? this.#document["paths"] : {};
    const operations: string[] = [];
    for (const [path, value] of Object.entries(paths)) {
      const pathItem = resolve(this.#document, value);
      if (pathItem === undefined) continue;
      for (const [method, entry] of Object.entries(pathItem)) {
        if (!isRecord(entry) || ["parameters", "summary", "description", "servers", "$ref"].includes(method)) continue;
        const call = METHODS[method];
        if (call === undefined) {
          this.#warn("method-unsupported", `${method.toUpperCase()} ${path}`, `${method.toUpperCase()} ${path}: sdkloom has no ${method.toUpperCase()} operations; left out`, entry);
          continue;
        }
        const name = this.#operationName(entry, method, path);
        if (isRecord(entry["callbacks"]) && Object.keys(entry["callbacks"]).length > 0) {
          this.#warn("callbacks-ignored", name, `${name}: callbacks (${Object.keys(entry["callbacks"]).join(", ")}) are not part of the SDK; left out`, entry["callbacks"]);
        }
        const doc = text(entry["summary"]) ?? text(entry["description"]);
        const auth = this.#operationSecurity(entry, name);
        const spec = [
          ...this.#parameters(path, pathItem, entry, name),
          // A HEAD request has no body and its response has none: only its headers count.
          ...(call === "head" ? [] : this.#body(entry, name)),
          ...this.#responses(entry, name).filter((part) => call !== "head" || !/^(returns|events|accept):/.test(part)),
          ...(entry["deprecated"] === true ? [`deprecated: ${str("Deprecated in the OpenAPI document.")}`] : []),
          ...(auth.public ? ["auth: []"] : []),
          ...(doc === undefined ? [] : [`doc: ${str(doc)}`]),
        ];
        if (auth.comment !== undefined) operations.push(auth.comment);
        operations.push(`${key(name)}: ${call}(${str(path)}${spec.length === 0 ? "" : `, { ${spec.join(", ")} }`}),`);
      }
    }
    return operations;
  }

  /**
   * An operation's own `security`. `security: []` makes it public: `auth: []` skips every SDK-wide authentication
   * middleware (those declared with `auth: true`, as the recipes are). Other requirements that differ from the
   * document's are alternatives (OR) of schemes that apply together (AND); they name middleware the definition does not
   * import yet, so a comment spells out the `auth` to write once the recipes are added.
   */
  #operationSecurity(operation: Schema, name: string): { readonly public: boolean; readonly comment?: string } {
    const own = operation["security"];
    if (!Array.isArray(own)) return { public: false };
    const requirements = own.filter(isRecord);
    if (requirements.length === 0) return { public: true };
    const global = this.#document["security"];
    if (JSON.stringify(own) === JSON.stringify(global)) return { public: false };
    const names = (requirement: Schema): string[] => Object.keys(requirement).map((scheme) => this.#recipe(scheme) ?? scheme);
    const alternatives = requirements.map((requirement) => `[${names(requirement).join(", ")}]`);
    const optional = requirements.some((requirement) => Object.keys(requirement).length === 0);
    const unknown = requirements.flatMap((requirement) => Object.keys(requirement)).filter((scheme) => this.#recipe(scheme) === undefined);
    if (unknown.length > 0) {
      this.#warn("security-scheme-unsupported", name, `${name}: security scheme ${[...new Set(unknown)].map(commentText).join(", ")} has no recipe; write a middleware for it`, own);
    }
    const what = optional ? "authentication is optional" : requirements.length > 1 ? "any one of these authenticates" : "this authenticates";
    return { public: false, comment: `// ${commentText(name)}: ${what}; once the recipes are in use, add auth: [${alternatives.join(", ")}].` };
  }

  /**
   * OpenAPI 3.1 webhooks are requests the API sends. Their payload types are declared as models, so they are there to use,
   * and a comment names each one: a webhook needs a signature scheme the document does not carry, so none is invented.
   */
  #webhooks(): string[] {
    const webhooks = this.#document["webhooks"];
    if (!isRecord(webhooks) || Object.keys(webhooks).length === 0) return [];
    const lines: string[] = [];
    for (const [hook, value] of Object.entries(webhooks)) {
      const item = resolve(this.#document, value);
      const entry = item === undefined ? undefined : Object.entries(item).find(([method, operation]) => METHODS[method] !== undefined && isRecord(operation));
      const operation = entry === undefined ? undefined : (entry[1] as Schema);
      const body = operation === undefined ? undefined : resolve(this.#document, operation["requestBody"]);
      const content = body !== undefined && isRecord(body["content"]) ? body["content"] : {};
      const json = Object.keys(content).find((type) => /^application\/([a-z.+-]*\+)?json/i.test(type));
      const payload = json === undefined ? undefined : (content[json] as Schema)["schema"];
      const type = payload === undefined ? undefined : this.#schemas.type(payload, `${pascal(hook)}Payload`, { place: "body", nulls: "drop", direction: "response" });
      lines.push(`// Webhook ${commentText(hook)}${type === undefined ? " (no JSON payload in the document)" : `: payload ${commentText(type)}`}. Add it to \`webhooks\` with webhook({ payload, signature: hmacSignature({...}) }) once you know how the API signs requests.`);
    }
    this.#warn("webhooks-ignored", "webhooks", `webhooks (${Object.keys(webhooks).join(", ")}) need a signature scheme the document does not give; the payload types are models and each webhook is listed in a comment`, webhooks);
    return lines;
  }

  run(): string {
    const info = isRecord(this.#document["info"]) ? this.#document["info"] : {};
    const title = text(info["title"]) ?? "Api";
    const servers = this.#servers();
    const security = this.#security();
    const operations = this.#operations();
    const webhooks = this.#webhooks();
    const doc = text(info["description"]) ?? title;
    const lines = [
      `// Imported from an OpenAPI ${String(this.#document["openapi"])} document by \`sdkloom import openapi\`. It is your definition now:`,
      "// review the names, add middleware (authentication, retries) and edit it as the API needs.",
      ...security,
      ...webhooks,
      "",
      "",
      ...this.#schemas.declarations,
      ...(this.#schemas.declarations.length === 0 ? [] : [""]),
      `export default sdk(${str(pascal(title))}, {`,
      `  doc: ${str(doc)},`,
      `  servers: { ${servers.join(", ")} },`,
      "  operations: {",
      ...operations.map((operation) => `    ${operation}`),
      "  },",
      "});",
      "",
    ];
    const body = lines.join("\n");
    const used = [...CORE_NAMES.filter((name) => name === "sdk" || new RegExp(`(^|[^.\\w])${name}[(.]`, "m").test(body)), ...this.#schemas.typeImports.map((name) => `type ${name}`)];
    const source = body.replace("\n\n", `\n\nimport { ${used.join(", ")} } from "@sdkloom/core";\n`);
    this.#schemas.summary.forEach((message) => this.#diagnostics.add("int64-as-int", "document", message));
    return source;
  }
}

/** True when a response has a body: it names at least one media type. */
function hasContent(response: Schema | undefined): boolean {
  return response !== undefined && isRecord(response["content"]) && Object.keys(response["content"]).length > 0;
}

/** Reads an OpenAPI 3.0 or 3.1 document (already parsed from JSON) into an sdkloom definition. */
export function importOpenApi(document: unknown, options: ImportOptions = {}): ImportResult {
  if (!isRecord(document)) throw new OpenApiError("an OpenAPI document is a JSON object");
  const version = document["openapi"];
  if (typeof version !== "string" || !/^3\.[01]\.\d+$/.test(version)) {
    throw new OpenApiError(`only OpenAPI 3.0 and 3.1 are supported; this document says ${JSON.stringify(document["openapi"] ?? document["swagger"] ?? null)}`);
  }
  const overlay: Overlay = options.overlay === undefined ? parseOverlay({}) : parseOverlay(options.overlay);
  const diagnostics = new Diagnostics();
  const selection = mergeSelections(overlay.select, { ...EMPTY_SELECTION, ...options.select });
  const prepared = prepare(document, overlay, selection, diagnostics);
  const importer = new Importer(prepared.document, diagnostics, prepared.modelNames);
  const source = importer.run();
  const components = isRecord(prepared.document["components"]) ? prepared.document["components"] : {};
  const list = acknowledge(diagnostics.list, overlay.acknowledge);
  return {
    source,
    warnings: list.map((diagnostic) => diagnostic.message),
    diagnostics: list,
    summary: {
      operations: prepared.operations,
      models: { total: isRecord(components["schemas"]) ? Object.keys(components["schemas"]).length : 0, declared: importer.declared },
      overlayApplied: prepared.applied,
    },
  };
}
