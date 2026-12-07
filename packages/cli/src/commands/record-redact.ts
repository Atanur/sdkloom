// What `sdkloom record` removes from a scenario before it is written. A scenario is often committed, so by default no
// bearer token, cookie or obvious personal data reaches the file; `--keep` is the explicit opt-in and `--redact` adds
// more names. Every function here is pure: it returns new values and only writes to the report it is given.

export const REDACTED = "[redacted]";
export const REDACTED_EMAIL = "redacted@example.com";

export const CATEGORIES = ["tokens", "cookies", "pii"] as const;
export type Category = (typeof CATEGORIES)[number];

export interface RedactPolicy {
  /** Categories the author chose to keep as they are (--keep tokens|cookies|pii|all). */
  readonly keepCategories: ReadonlySet<Category>;
  /** Header or field names kept as they are (--keep authorization, --keep email). */
  readonly keepNames: ReadonlySet<string>;
  /** Extra header or field names to redact (--redact nickname). It wins over --keep. */
  readonly redactNames: ReadonlySet<string>;
}

export interface RedactReport {
  add(scope: string, name: string): void;
  /** One line per scope, naming what was redacted and never its value. */
  lines(): string[];
}

const CATEGORY_ALIASES: Readonly<Record<string, readonly Category[]>> = {
  all: CATEGORIES,
  tokens: ["tokens"],
  token: ["tokens"],
  cookies: ["cookies"],
  cookie: ["cookies"],
  pii: ["pii"],
};

/** `Access-Token`, `access_token` and `accessToken` are one name. */
export function normalizeName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function splitList(text: string | undefined): string[] {
  return (text ?? "").split(",").map((part) => part.trim().toLowerCase()).filter((part) => part !== "");
}

export function parsePolicy(keep: string | undefined, redact: string | undefined): RedactPolicy {
  const keepItems = splitList(keep);
  return {
    keepCategories: new Set(keepItems.flatMap((item) => CATEGORY_ALIASES[item] ?? [])),
    keepNames: new Set(keepItems.filter((item) => CATEGORY_ALIASES[item] === undefined).map(normalizeName)),
    redactNames: new Set(splitList(redact).map(normalizeName)),
  };
}

/** Said to the author before the file is written, so an opt-in is never silent. */
export function describeKept(policy: RedactPolicy): string | undefined {
  const parts = [...policy.keepCategories, ...policy.keepNames];
  return parts.length === 0 ? undefined : parts.join(", ");
}

export function createReport(): RedactReport {
  const scopes = new Map<string, Set<string>>();
  return {
    add(scope, name) {
      scopes.set(scope, (scopes.get(scope) ?? new Set<string>()).add(name));
    },
    lines: () => [...scopes].map(([scope, names]) => `${scope}: ${[...names].join(", ")}`),
  };
}

const TOKEN_NAME = /authorization|token|secret|apikey|password|passwd|privatekey|credential|sessionid|^auth$|^xauth/;
const PII_NAME = /email|phone|mobile|^ssn$|socialsecurity|taxid|nationalid|passport|birth|^dob$|firstname|lastname|fullname|givenname|familyname|surname|address|^street|postalcode|^zip|iban|cardnumber|creditcard|^cvv$|^cvc$/;
const COOKIE_NAME = /^(set)?cookie2?$/;

function categoryOf(name: string, header: boolean): Category | undefined {
  const normalized = normalizeName(name);
  if (header && COOKIE_NAME.test(normalized)) return "cookies";
  if (TOKEN_NAME.test(normalized)) return "tokens";
  if (PII_NAME.test(normalized)) return "pii";
  return undefined;
}

function isForced(policy: RedactPolicy, name: string, header: boolean): boolean {
  const normalized = normalizeName(name);
  if (policy.redactNames.has(normalized)) return true;
  const category = categoryOf(name, header);
  return category !== undefined && !policy.keepCategories.has(category) && !policy.keepNames.has(normalized);
}

const TOKEN_VALUES: readonly (readonly [RegExp, string])[] = [
  [/\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi, `Bearer ${REDACTED}`],
  [/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g, REDACTED],
  [/\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{8,}/g, REDACTED],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, REDACTED],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, REDACTED],
  [/\bAKIA[0-9A-Z]{16}\b/g, REDACTED],
];
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const NATIONAL_ID = /\b\d{3}-\d{2}-\d{4}\b/g;

function replaceShapes(text: string, patterns: readonly (readonly [RegExp, string])[]): string {
  return patterns.reduce((current, [pattern, replacement]) => current.replace(pattern, replacement), text);
}

/** Token-, email- and id-shaped values are redacted wherever they appear, whatever their field is called. */
function redactShapes(text: string, policy: RedactPolicy, scope: string, report: RedactReport): string {
  const tokens = policy.keepCategories.has("tokens") ? text : replaceShapes(text, TOKEN_VALUES);
  if (tokens !== text) report.add(scope, "token-shaped values");
  const personal = policy.keepCategories.has("pii") ? tokens : replaceShapes(tokens, [[EMAIL, REDACTED_EMAIL], [NATIONAL_ID, REDACTED]]);
  if (personal !== tokens) report.add(scope, "email addresses and ids");
  return personal;
}

function redactString(text: string): string {
  if (text === "") return text;
  return new RegExp(`^${EMAIL.source}$`).test(text) ? REDACTED_EMAIL : REDACTED;
}

/** `forcedBy` names the field that redacts everything under it; `kept` is set under a field the author kept by name. */
function walk(value: unknown, policy: RedactPolicy, scope: string, report: RedactReport, forcedBy: string | undefined, kept: boolean): unknown {
  if (typeof value === "string") {
    if (forcedBy !== undefined) {
      if (value !== "") report.add(scope, forcedBy);
      return redactString(value);
    }
    return kept ? value : redactShapes(value, policy, scope, report);
  }
  if (Array.isArray(value)) return value.map((item) => walk(item, policy, scope, report, forcedBy, kept));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        walk(item, policy, scope, report, forcedBy ?? (isForced(policy, key, false) ? key : undefined), kept || (policy.keepNames.has(normalizeName(key)) && !policy.redactNames.has(normalizeName(key)))),
      ]),
    );
  }
  return value;
}

/**
 * Redacts the string values of a JSON document: every value under a credential or personal-data field name, and any
 * token-, email- or id-shaped string. Numbers and booleans are left alone so the SDK still decodes the document.
 * Run it on every copy of a value in a scenario (response body, expected result, request body, arguments) so they
 * stay equal and the scenario still replays.
 */
export function redactJson(value: unknown, policy: RedactPolicy, scope: string, report: RedactReport): unknown {
  return walk(value, policy, scope, report, undefined, false);
}

function decode(text: string): string {
  try {
    return decodeURIComponent(text.replace(/\+/g, " "));
  } catch {
    return text;
  }
}

/** Redacts credential and personal-data parameters in the query string of a request path. */
export function redactQuery(path: string, policy: RedactPolicy, report: RedactReport): string {
  const start = path.indexOf("?");
  if (start === -1) return path;
  const pairs = path.slice(start + 1).split("&").map((pair) => {
    const equals = pair.indexOf("=");
    if (equals === -1) return pair;
    const rawKey = pair.slice(0, equals);
    const key = decode(rawKey);
    const value = decode(pair.slice(equals + 1));
    if (isForced(policy, key, false)) {
      report.add("request query", key);
      return value === "" ? pair : `${rawKey}=${encodeURIComponent(redactString(value))}`;
    }
    const cleaned = redactShapes(value, policy, "request query", report);
    return cleaned === value ? pair : `${rawKey}=${encodeURIComponent(cleaned)}`;
  });
  return `${path.slice(0, start)}?${pairs.join("&")}`;
}

/**
 * Whether a header may be saved. A credential, cookie or personal-data header is dropped (not rewritten, so the
 * replay does not compare a made-up value) unless the author kept it, or it carries a known config secret, which the
 * caller masks.
 */
export function keepsHeader(name: string, value: string, policy: RedactPolicy, scope: string, report: RedactReport, carriesKnownSecret: (value: string) => boolean): boolean {
  const normalized = normalizeName(name);
  const category = categoryOf(name, true);
  const redactedByName = policy.redactNames.has(normalized);
  const redacted = redactedByName || (category !== undefined && !policy.keepCategories.has(category) && !policy.keepNames.has(normalized));
  if (!redacted) return true;
  if (category === "tokens" && !redactedByName && carriesKnownSecret(value)) return true;
  report.add(scope, name.toLowerCase());
  return false;
}
