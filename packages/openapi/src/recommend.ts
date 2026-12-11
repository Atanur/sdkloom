// Recipe recommendations: which ready-made middleware (`sdkloom recipe add <name>`) an OpenAPI document suggests, and the
// evidence for each. The importer never adds middleware itself; this only reports, so a project changes only when its author
// runs the command. The result depends on the document alone and is ordered, so the same document gives the same list.

import { isRecord, type Schema } from "./schemas.ts";

export interface RecipeRecommendation {
  /** The recipe name, as `sdkloom recipe add <recipe>` takes it. */
  readonly recipe: string;
  /** Why it applies, in one sentence. */
  readonly reason: string;
  /** Where the document shows it: up to MAX_EVIDENCE places such as `securitySchemes.token` or `GET /pets responses.429`. */
  readonly evidence: readonly string[];
  /** How many places in all (evidence lists only the first ones). */
  readonly count: number;
}

const MAX_EVIDENCE = 3;

/** The order recommendations are listed in: authentication first, then resilience, then request decoration. */
const ORDER = ["bearer", "basic", "apiKeyHeader", "oauthClientCredentials", "hmacSign", "retry", "rateLimit", "idempotencyKey", "apiVersionHeader", "requestId"] as const;
type RecipeName = (typeof ORDER)[number];

const REASONS: Readonly<Record<RecipeName, string>> = {
  bearer: "an HTTP bearer security scheme: send the token in the Authorization header",
  basic: "an HTTP basic security scheme: send the user name and password in the Authorization header",
  apiKeyHeader: "an API key sent in a header",
  oauthClientCredentials: "an OAuth 2 client-credentials flow: fetch and cache an access token before each call",
  hmacSign: "requests carry a signature header: sign each request with a shared secret",
  retry: "operations answer 429 or 503, or send Retry-After: retry them with backoff",
  rateLimit: "responses carry rate-limit headers: wait for the window to reset instead of failing",
  idempotencyKey: "operations take an Idempotency-Key header: send a fresh key so retries are safe",
  apiVersionHeader: "operations take an API version header: pin the version every call sends",
  requestId: "operations take or return a request id header: send one per call to correlate logs",
};

const METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"] as const;

/** A local `$ref` (`#/components/...`) followed once; anything else is returned as it is. */
function deref(document: Schema, value: unknown): Schema | undefined {
  if (!isRecord(value)) return undefined;
  const ref = value["$ref"];
  if (typeof ref !== "string" || !ref.startsWith("#/")) return value;
  let node: unknown = document;
  for (const part of ref.slice(2).split("/")) {
    node = isRecord(node) ? node[part.replaceAll("~1", "/").replaceAll("~0", "~")] : undefined;
  }
  return isRecord(node) ? node : undefined;
}

function securityRecipe(scheme: Schema): RecipeName | undefined {
  const type = scheme["type"];
  const httpScheme = String(scheme["scheme"] ?? "").toLowerCase();
  if (type === "http" && httpScheme === "bearer") return "bearer";
  if (type === "http" && httpScheme === "basic") return "basic";
  if (type === "apiKey" && scheme["in"] === "header") return /signature/i.test(String(scheme["name"] ?? "")) ? "hmacSign" : "apiKeyHeader";
  const flows = scheme["flows"];
  if (type === "oauth2" && isRecord(flows) && isRecord(flows["clientCredentials"])) return "oauthClientCredentials";
  return undefined;
}

function headerParameterRecipe(name: string): RecipeName | undefined {
  const lower = name.toLowerCase();
  if (lower === "idempotency-key" || lower === "x-idempotency-key") return "idempotencyKey";
  if (/(^|-)(api-)?version$/.test(lower)) return "apiVersionHeader";
  if (lower === "x-request-id" || lower === "x-correlation-id" || lower === "request-id") return "requestId";
  if (/signature/.test(lower)) return "hmacSign";
  return undefined;
}

function responseHeaderRecipe(name: string): RecipeName | undefined {
  const lower = name.toLowerCase();
  if (lower === "retry-after") return "retry";
  if (/^(x-)?rate-?limit/.test(lower)) return "rateLimit";
  if (lower === "x-request-id" || lower === "request-id") return "requestId";
  return undefined;
}

/** Collects evidence per recipe; each place is counted once. */
class Evidence {
  readonly #places = new Map<RecipeName, Set<string>>();

  add(recipe: RecipeName | undefined, place: string): void {
    if (recipe === undefined) return;
    const places = this.#places.get(recipe) ?? new Set<string>();
    places.add(place);
    this.#places.set(recipe, places);
  }

  list(): readonly RecipeRecommendation[] {
    return ORDER.filter((recipe) => this.#places.has(recipe)).map((recipe) => {
      const places = [...(this.#places.get(recipe) ?? [])];
      return { recipe, reason: REASONS[recipe], evidence: places.slice(0, MAX_EVIDENCE), count: places.length };
    });
  }
}

function scanOperation(document: Schema, evidence: Evidence, where: string, parameters: readonly unknown[], operation: Schema): void {
  for (const raw of parameters) {
    const parameter = deref(document, raw);
    if (parameter?.["in"] === "header" && typeof parameter["name"] === "string") evidence.add(headerParameterRecipe(parameter["name"]), `${where} header ${parameter["name"]}`);
  }
  const responses = isRecord(operation["responses"]) ? operation["responses"] : {};
  for (const [status, raw] of Object.entries(responses)) {
    if (status === "429" || status === "503") evidence.add("retry", `${where} responses.${status}`);
    const response = deref(document, raw);
    const headers = isRecord(response?.["headers"]) ? (response["headers"] as Schema) : {};
    Object.keys(headers).forEach((name) => evidence.add(responseHeaderRecipe(name), `${where} responses.${status} header ${name}`));
  }
}

/** The recipes the document suggests, each with the places that show it. Never throws on a malformed document. */
export function recommendRecipes(document: unknown): readonly RecipeRecommendation[] {
  if (!isRecord(document)) return [];
  const evidence = new Evidence();
  const components = isRecord(document["components"]) ? document["components"] : {};
  const schemes = isRecord(components["securitySchemes"]) ? components["securitySchemes"] : {};
  for (const [name, raw] of Object.entries(schemes)) {
    const scheme = deref(document, raw);
    if (scheme !== undefined) evidence.add(securityRecipe(scheme), `securitySchemes.${name}`);
  }
  const paths = isRecord(document["paths"]) ? document["paths"] : {};
  for (const path of Object.keys(paths).sort()) {
    const item = deref(document, paths[path]);
    if (item === undefined) continue;
    const shared = Array.isArray(item["parameters"]) ? item["parameters"] : [];
    for (const method of METHODS) {
      const operation = item[method];
      if (!isRecord(operation)) continue;
      const own = Array.isArray(operation["parameters"]) ? operation["parameters"] : [];
      scanOperation(document, evidence, `${method.toUpperCase()} ${path}`, [...shared, ...own], operation);
    }
  }
  return evidence.list();
}

/** The recommendations as text lines for a command's report; empty when there are none. */
export function renderRecommendations(recommendations: readonly RecipeRecommendation[], indent = "  "): readonly string[] {
  if (recommendations.length === 0) return [];
  return [
    "Recipes that may apply (nothing was added; run sdkloom recipe add <name> for the ones you want):",
    ...recommendations.map((entry) => `${indent}${entry.recipe}: ${entry.reason} (${entry.evidence.join(", ")}${entry.count > entry.evidence.length ? `, and ${entry.count - entry.evidence.length} more` : ""})`),
  ];
}
