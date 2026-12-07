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
const CORE_NAMES = ["del", "get", "model", "patch", "post", "put", "sdk", "t", "union"] as const;

const METHODS: Readonly<Record<string, string>> = { get: "get", post: "post", put: "put", patch: "patch", delete: "del" };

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

  /** Comments naming the recipe for each security scheme: sdkloom keeps authentication in middleware you own. */
  #security(): string[] {
    const components = isRecord(this.#document["components"]) ? this.#document["components"] : {};
    const schemes = isRecord(components["securitySchemes"]) ? components["securitySchemes"] : {};
    return Object.entries(schemes).flatMap(([name, value]) => {
      const scheme = resolve(this.#document, value);
      if (scheme === undefined) return [];
      const flows = scheme["flows"];
      const recipe =
        scheme["type"] === "apiKey" && scheme["in"] === "header"
          ? "apiKeyHeader"
          : scheme["type"] === "http" && String(scheme["scheme"]).toLowerCase() === "bearer"
            ? "bearer"
            : scheme["type"] === "http" && String(scheme["scheme"]).toLowerCase() === "basic"
              ? "basic"
              : scheme["type"] === "oauth2" && isRecord(flows) && isRecord(flows["clientCredentials"])
                ? "oauthClientCredentials"
                : undefined;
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
    const groups: Record<string, string[]> = { path: [], query: [], headers: [] };
    // Names in code: camelCase of a wire name with punctuation; a clash keeps the wire name itself.
    const taken = new Set<string>();
    for (const parameter of byKey.values()) {
      const wire = parameter["in"] === "header" ? String(parameter["name"]).toLowerCase() : String(parameter["name"]);
      if (parameterName(wire) === wire) taken.add(wire);
    }
    for (const parameter of byKey.values()) {
      const where = String(parameter["in"]);
      const paramName = String(parameter["name"]);
      if (where === "cookie") {
        this.#warn("cookie-parameter", name, `${name}: cookie parameter ${paramName} is not supported; left out`, parameter);
        continue;
      }
      const group = groups[where === "header" ? "headers" : where];
      if (group === undefined) continue;
      const doc = text(parameter["description"]);
      const schema = isRecord(parameter["schema"]) ? { ...parameter["schema"], ...(doc === undefined ? {} : { description: doc }) } : undefined;
      const type = this.#schemas.type(schema, `${pascal(name)}${pascal(paramName)}`);
      const required = where === "path" || parameter["required"] === true;
      const wire = where === "header" ? paramName.toLowerCase() : paramName;
      const given = parameterName(wire);
      const publicName = given === wire || taken.has(given) ? wire : given;
      taken.add(publicName);
      const sent = publicName === wire ? type : `t.wire(${str(wire)}, ${type})`;
      group.push(`${key(publicName)}: ${required ? sent : `t.optional(${sent})`}`);
    }
    return Object.entries(groups)
      .filter(([, entries]) => entries.length > 0)
      .map(([group, entries]) => `${group}: { ${entries.join(", ")} }`);
  }

  #body(operation: Schema, name: string): string | undefined {
    const body = resolve(this.#document, operation["requestBody"]);
    if (body === undefined) return undefined;
    const content = isRecord(body["content"]) ? body["content"] : {};
    const types = Object.keys(content);
    const json = types.find((type) => /^application\/([a-z.+-]*\+)?json/i.test(type));
    if (json !== undefined) return `body: ${this.#schemas.type((content[json] as Schema)["schema"] ?? undefined, `${pascal(name)}Request`, "body")}`;
    if (types.some((type) => type.toLowerCase() === "multipart/form-data")) return "body: t.multipart()";
    if (types.length > 0 && !types.some((type) => /octet-stream|^image\/|^audio\/|^video\/|^application\/pdf/i.test(type))) {
      this.#warn("body-raw-bytes", name, `${name}: a ${types.join(", ")} body is sent as raw bytes (t.bytes()); encode it yourself or use a middleware`, body);
    }
    return types.length > 0 ? "body: t.bytes()" : undefined;
  }

  /** returns or events from the first 2xx response, and errors from the 4xx and 5xx ones. */
  #responses(operation: Schema, name: string): string[] {
    const responses = isRecord(operation["responses"]) ? operation["responses"] : {};
    const parts: string[] = [];
    const success = Object.keys(responses)
      .filter((status) => /^2\d\d$/.test(status))
      .sort()[0];
    const response = success === undefined ? undefined : resolve(this.#document, responses[success]);
    const content = response !== undefined && isRecord(response["content"]) ? response["content"] : {};
    const types = Object.keys(content);
    const json = types.find((type) => /^application\/([a-z.+-]*\+)?json/i.test(type));
    if (types.some((type) => type.toLowerCase() === "text/event-stream")) {
      const stream = content["text/event-stream"];
      const itemSchema = isRecord(stream) ? stream["itemSchema"] : undefined;
      const properties = isRecord(itemSchema) ? itemSchema["properties"] : undefined;
      const data = isRecord(properties) ? properties["data"] : undefined;
      parts.push(`events: ${data === undefined ? "t.string()" : this.#schemas.type(data, `${pascal(name)}Event`)}`);
    } else if (json !== undefined) {
      parts.push(`returns: ${this.#schemas.type((content[json] as Schema)["schema"] ?? undefined, `${pascal(name)}Response`, "body")}`);
    } else if (types.length > 0) {
      parts.push("returns: t.bytes()");
    }
    const ignored = Object.entries(responses).filter(([status]) => status !== success && !/^[45]\d\d$/.test(status));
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
        return `${status}: ${schema === undefined || schema === null ? errorName : `{ name: ${errorName}, type: ${this.#schemas.type(schema, `${pascal(name)}Error${status}`, "body")} }`}`;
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
        const spec = [
          ...this.#parameters(path, pathItem, entry, name),
          ...[this.#body(entry, name)].filter((part): part is string => part !== undefined),
          ...this.#responses(entry, name),
          ...(entry["deprecated"] === true ? [`deprecated: ${str("Deprecated in the OpenAPI document.")}`] : []),
          ...(doc === undefined ? [] : [`doc: ${str(doc)}`]),
        ];
        operations.push(`${key(name)}: ${call}(${str(path)}${spec.length === 0 ? "" : `, { ${spec.join(", ")} }`}),`);
      }
    }
    return operations;
  }

  run(): string {
    const info = isRecord(this.#document["info"]) ? this.#document["info"] : {};
    const title = text(info["title"]) ?? "Api";
    const servers = this.#servers();
    const security = this.#security();
    const operations = this.#operations();
    const webhooks = this.#document["webhooks"];
    if (isRecord(webhooks) && Object.keys(webhooks).length > 0) {
      this.#warn("webhooks-ignored", "webhooks", `webhooks (${Object.keys(webhooks).join(", ")}) are not part of the SDK; left out`, webhooks);
    }
    const doc = text(info["description"]) ?? title;
    const lines = [
      `// Imported from an OpenAPI ${String(this.#document["openapi"])} document by \`sdkloom import openapi\`. It is your definition now:`,
      "// review the names, add middleware (authentication, retries) and edit it as the API needs.",
      ...security,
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
    const used = CORE_NAMES.filter((name) => name === "sdk" || new RegExp(`(^|[^.\\w])${name}[(.]`, "m").test(body));
    const source = body.replace("\n\n", `\n\nimport { ${used.join(", ")} } from "@sdkloom/core";\n`);
    this.#schemas.summary.forEach((message) => this.#diagnostics.add("int64-as-int", "document", message));
    return source;
  }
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
