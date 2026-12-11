// sdkloom TypeScript kit: decoding and encoding JSON values.

import { INSPECT, REDACTED } from "./http.ts";

// @block       models.decode
// @summary     Checks decoded JSON against the expected type; keeps object fields and enum values it does not know. Null for an optional field that cannot be null reads as absent: many servers send null for a field they leave out. A 64-bit integer (int64) is a bigint with every digit; a plain integer beyond 2^53 is refused.
// @versions    >=18
// @source      [1] https://www.rfc-editor.org/rfc/rfc8259#section-4
// @quote       [1] "An object structure is represented as a pair of curly brackets surrounding zero or more name/value pairs (or members)."
// @retrieved   2026-12-05
// @tests       tests/models.test.ts
// @requirement SDKL-JSON-001
// @requirement SDKL-JSON-002
// @requirement SDKL-JSON-003
// @requirement SDKL-JSON-006
export type JsonObject = { readonly [key: string]: unknown };
export type Decoder<T> = (value: unknown, path: string) => T;

export class DecodeError extends Error {
  readonly path: string;

  constructor(path: string, message: string) {
    super(`${path}: ${message}`);
    this.name = "DecodeError";
    this.path = path;
  }
}

function describe(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "string") return `string ${JSON.stringify(value)}`;
  if (typeof value === "object") return "object";
  return `${typeof value} ${String(value)}`;
}

function mismatch(path: string, expected: string, value: unknown): DecodeError {
  return new DecodeError(path, `expected ${expected}, got ${describe(value)}`);
}

const DECIMAL = /^-?\d+(\.\d+)?$/;

export function asObject(value: unknown, path: string): JsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw mismatch(path, "an object", value);
  return value as JsonObject;
}

export function asString(value: unknown, path: string): string {
  if (typeof value !== "string") throw mismatch(path, "a string", value);
  return value;
}

/** An integer beyond 2^53 arrives as a bigint (see parseJson); as a plain number it is the nearest double. */
export function asNumber(value: unknown, path: string): number {
  if (typeof value === "bigint") return Number(value);
  if (typeof value !== "number" || !Number.isFinite(value)) throw mismatch(path, "a number", value);
  return value;
}

export function asInteger(value: unknown, path: string): number {
  // An integer beyond 2^53 arrives as a bigint (see parseJson); a number cannot hold it, so it is refused, not rounded.
  if (typeof value === "bigint" || (typeof value === "number" && Number.isInteger(value) && !Number.isSafeInteger(value))) {
    throw new DecodeError(path, "is outside the safe integer range (2^53); a number in JavaScript would lose digits, so declare the field as t.int64(), which is a bigint");
  }
  if (typeof value !== "number" || !Number.isInteger(value)) throw mismatch(path, "an integer", value);
  return value;
}

const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;

/** A signed 64-bit integer as a bigint, with every digit; a JSON number that fits a double exactly is accepted as it is. */
export function asInt64(value: unknown, path: string): bigint {
  const wide = typeof value === "bigint" ? value : typeof value === "number" && Number.isSafeInteger(value) ? BigInt(value) : undefined;
  if (wide === undefined) throw mismatch(path, "a 64-bit integer", value);
  if (wide < INT64_MIN || wide > INT64_MAX) throw new DecodeError(path, `is outside the 64-bit integer range: ${String(wide)}`);
  return wide;
}

export function asBoolean(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") throw mismatch(path, "a boolean", value);
  return value;
}

/** Decimals travel as strings to keep every digit; plain JSON numbers are accepted too. */
export function asDecimal(value: unknown, path: string): string {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "bigint") return String(value);
  if (typeof value === "string" && DECIMAL.test(value)) return value;
  throw mismatch(path, "a decimal", value);
}

/** Any string is accepted so a value added by the server later does not break the SDK. */
export function asEnum<V extends string>(value: unknown, path: string, known: readonly V[]): V | (string & {}) {
  if (typeof value !== "string") throw mismatch(path, `one of ${known.join(", ")}`, value);
  return value;
}

export function asArray<T>(value: unknown, path: string, item: Decoder<T>): T[] {
  if (!Array.isArray(value)) throw mismatch(path, "an array", value);
  return value.map((entry: unknown, index) => item(entry, `${path}[${index}]`));
}

export function asMap<T>(value: unknown, path: string, item: Decoder<T>): Record<string, T> {
  const object = asObject(value, path);
  return Object.fromEntries(Object.entries(object).map(([key, entry]) => [key, item(entry, `${path}.${key}`)]));
}

/** What JSON calls a value: a oneOf is read by it. Numbers that are not finite are not JSON, so they read as "other". */
export function jsonKind(value: unknown): "string" | "number" | "boolean" | "array" | "object" | "null" | "other" {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "string") return "string";
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "object") return "object";
  return typeof value === "bigint" || (typeof value === "number" && Number.isFinite(value)) ? "number" : "other";
}

/** The error for a value whose JSON kind is none of a oneOf's variants. */
export function oneOfMismatch(path: string, kinds: readonly string[], value: unknown): DecodeError {
  return mismatch(path, `a value of one of these JSON kinds: ${kinds.join(", ")}`, value);
}

/**
 * The object without the given keys. Generated decoders keep fields they do not know by spreading the object, then set
 * the known ones; an optional field read as absent (null where it cannot be null) must not come back through the spread.
 */
export function omit(object: JsonObject, keys: readonly string[]): JsonObject {
  return Object.fromEntries(Object.entries(object).filter(([key]) => !keys.includes(key)));
}

export interface FieldFlags {
  readonly optional: boolean;
  readonly nullable: boolean;
}

/**
 * Reads one field: absent is allowed only when optional, null when nullable. Many servers send null for a field they
 * leave out, so null for an optional field that cannot be null reads as absent.
 */
export function field<T>(object: JsonObject, name: string, path: string, decode: Decoder<T>, flags: FieldFlags): T | undefined | null {
  const fieldPath = `${path}.${name}`;
  const value = object[name];
  if (value === undefined) {
    if (flags.optional) return undefined;
    throw new DecodeError(fieldPath, "is required");
  }
  if (value === null && flags.nullable) return null;
  if (value === null && flags.optional) return undefined;
  return decode(value, fieldPath);
}

/**
 * Makes console.log (util.inspect) show "[REDACTED]" for the named secret fields of a decoded model. The model stays a
 * plain object: the hook is not enumerable, so equality, spreading and JSON.stringify see only the data.
 */
export function redactFields<T extends object>(value: T, names: readonly string[]): T {
  Object.defineProperty(value, INSPECT, {
    enumerable: false,
    value: () => Object.fromEntries(Object.entries(value).map(([key, item]) => [key, names.includes(key) && item !== undefined && item !== null ? REDACTED : item])),
  });
  return value;
}
// @end

// @block       models.formats
// @summary     Decoders for the string formats and opaque values of a model: an RFC 3339 date-time and full-date and a UUID are checked and kept exactly as received (they stay strings); bytes travel as standard base64 (padding optional when reading, always written) and are a Uint8Array; unknown is any JSON value kept as received, null included.
// @versions    >=18
// @source      [1] https://www.rfc-editor.org/rfc/rfc3339#section-5.6
// @quote       [1] "full-date       = date-fullyear "-" date-month "-" date-mday"
// @source      [2] https://www.rfc-editor.org/rfc/rfc4648#section-4
// @quote       [2] "The Base 64 encoding is designed to represent arbitrary sequences of octets in a form that allows the use of both upper- and lowercase letters but that need not be human readable."
// @source      [3] https://developer.mozilla.org/en-US/docs/Web/API/Window/atob
// @quote       [3] "The atob() method of the Window interface decodes a string of data which has been encoded using Base64 encoding."
// @retrieved   2026-12-11
// @tests       tests/models.test.ts
// @requirement SDKL-JSON-001
// @requirement SDKL-JSON-002
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME_PATTERN = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|[+-](\d{2}):(\d{2}))$/;
const UUID_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;

function daysInMonth(year: number, month: number): number {
  if (month === 2) return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

function validDay(year: string, month: string, day: string): boolean {
  const m = Number(month);
  return m >= 1 && m <= 12 && Number(day) >= 1 && Number(day) <= daysInMonth(Number(year), m);
}

/** An RFC 3339 full-date (YYYY-MM-DD), kept as the string it came in. */
export function asDate(value: unknown, path: string): string {
  const match = typeof value === "string" ? DATE_PATTERN.exec(value) : null;
  if (typeof value !== "string" || match === null || !validDay(match[1] ?? "", match[2] ?? "", match[3] ?? "")) throw mismatch(path, "an RFC 3339 date", value);
  return value;
}

/** An RFC 3339 date-time (leap seconds and any offset allowed), kept as the string it came in. */
export function asDateTime(value: unknown, path: string): string {
  const match = typeof value === "string" ? DATE_TIME_PATTERN.exec(value) : null;
  const [, year = "", month = "", day = "", hour = "", minute = "", second = "", offsetHour, offsetMinute] = match ?? [];
  const valid =
    match !== null &&
    validDay(year, month, day) &&
    Number(hour) <= 23 &&
    Number(minute) <= 59 &&
    Number(second) <= 60 &&
    (offsetHour === undefined || (Number(offsetHour) <= 23 && Number(offsetMinute) <= 59));
  if (typeof value !== "string" || !valid) throw mismatch(path, "an RFC 3339 date-time", value);
  return value;
}

/** A UUID in its 8-4-4-4-12 hexadecimal form, any case and version, kept as the string it came in. */
export function asUuid(value: unknown, path: string): string {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) throw mismatch(path, "a UUID", value);
  return value;
}

/** Standard base64 (RFC 4648 section 4); the padding may be missing, any other alphabet, whitespace or length is refused. */
export function asBytes(value: unknown, path: string): Uint8Array {
  if (typeof value !== "string" || !BASE64_PATTERN.test(value)) throw mismatch(path, "base64 bytes", value);
  const data = value.replace(/=+$/, "");
  const padding = value.length - data.length;
  if (data.length % 4 === 1 || (padding > 0 && (value.length % 4 !== 0 || padding !== (4 - (data.length % 4)) % 4))) throw mismatch(path, "base64 bytes", value);
  return Uint8Array.from(atob(data), (char: string) => char.charCodeAt(0));
}

/** The base64 text (with padding) a Uint8Array is sent as. */
export function encodeBytes(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}

/** Any JSON value, null included; it is kept as received and written back unchanged. */
export function asUnknown(value: unknown, _path: string): unknown {
  return value;
}

/** An unknown model field: any JSON value except null, which a field that is not nullable does not accept. */
export function asPresent(value: unknown, path: string): unknown {
  if (value === null) throw mismatch(path, "a value other than null", value);
  return value;
}

/** What a oneOf decodes a value to when none of its variants matches; encoding writes the raw value back as received. */
export class UnknownValue {
  readonly raw: unknown;

  constructor(raw: unknown) {
    this.raw = raw;
  }
}

/** Whether the object has every one of these keys (a value may be null): how a oneOf picks an object variant. */
export function hasKeys(object: JsonObject, keys: readonly string[]): boolean {
  return keys.every((key) => object[key] !== undefined);
}
// @end

// @block       models.encode
// @summary     Serializes a value as UTF-8 JSON; a Uint8Array is written as base64, an unknown oneOf value as the raw value it held; fields set to undefined are left out, unknown union variants are written back exactly as received and a bigint is written as a JSON number with all its digits.
// @versions    >=18
// @source      [1] https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/JSON/stringify
// @quote       [1] "The JSON.stringify() static method converts a JavaScript value to a JSON string, optionally replacing values if a replacer function is specified or optionally including only the specified properties if a replacer array is specified."
// @source      [2] https://developer.mozilla.org/en-US/docs/Web/API/TextEncoder
// @quote       [2] "The TextEncoder interface enables you to encode a JavaScript string using UTF-8."
// @retrieved   2026-12-05
// @tests       tests/models.test.ts
// @requirement SDKL-JSON-001
// @requirement SDKL-JSON-004
function isUnknownVariant(value: unknown): value is { readonly raw: unknown } {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Readonly<Record<string, unknown>>;
  // The tag field is the union's discriminator ("type", "kind", ...), so any field may carry the "$unknown" marker.
  return typeof candidate["unknownTag"] === "string" && typeof candidate["raw"] === "object" && Object.values(candidate).includes("$unknown");
}

/** The items with each one encoded; generated encoders use it for list fields whose items are sent under other names. */
export function encodeArray<T>(items: readonly T[], encode: (item: T) => unknown): unknown[] {
  return items.map(encode);
}

/** The map with each value encoded; the keys are data and stay as they are. */
export function encodeMap<T>(entries: Readonly<Record<string, T>>, encode: (value: T) => unknown): Record<string, unknown> {
  return Object.fromEntries(Object.entries(entries).map(([key, value]) => [key, encode(value)]));
}

/**
 * The JSON text of a value. A bigint is written as the JSON number of its digits (JSON.stringify refuses it): it goes
 * through the encoder as a marked string, and the marks are replaced by the digits in the output.
 */
function stringifyJson(value: unknown): string {
  const nonce = `${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
  const mark = `sdkloom-int-${nonce}:`;
  const text = JSON.stringify(value, function (this: Record<string, unknown>, key: string, item: unknown) {
    // A Uint8Array is a base64 string; the raw value of this[key] is read because Buffer has a toJSON of its own.
    const own = this[key];
    if (own instanceof Uint8Array) return encodeBytes(own);
    if (typeof item === "bigint") return `${mark}${item}`;
    if (item instanceof UnknownValue) return item.raw;
    return isUnknownVariant(item) ? item.raw : item;
  });
  return typeof text === "string" && text.includes(mark) ? text.replace(new RegExp(`"${mark}(-?\\d+)"`, "g"), "$1") : text;
}

export function encodeJson(value: unknown): Uint8Array {
  return new TextEncoder().encode(stringifyJson(value));
}
// @end
