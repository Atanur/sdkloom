// Validates how an operation talks HTTP beyond its parameters: the media types of its body and result, form bodies,
// typed multipart bodies, optional results and response headers.

import { checkBoolean, checkOptionalText, createDuplicateTracker, IDENTIFIER, isNonEmptyString, isRecord, listAt, type Report } from "./checks.ts";
import { isJsonMediaType, isMediaType } from "./media.ts";
import { checkTypeNode, type TypeContext } from "./validate-types.ts";

/** Primitives a form field or a response header can be: text on the wire. */
const SCALARS: ReadonlySet<string> = new Set(["string", "int", "int64", "number", "bool", "decimal", "datetime", "secret"]);
const HEADER_TOKEN = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;

function isScalar(type: unknown): boolean {
  if (!isRecord(type)) return false;
  return type["kind"] === "enum" || (type["kind"] === "primitive" && typeof type["name"] === "string" && SCALARS.has(type["name"]));
}

function primitiveName(type: unknown): string | undefined {
  return isRecord(type) && type["kind"] === "primitive" && typeof type["name"] === "string" ? type["name"] : undefined;
}

/** The fields of a named object type, or undefined. */
function modelFields(types: unknown, name: unknown): readonly Record<string, unknown>[] | undefined {
  if (!Array.isArray(types)) return undefined;
  const named: unknown = types.find((entry: unknown) => isRecord(entry) && entry["name"] === name);
  if (!isRecord(named) || !isRecord(named["type"]) || named["type"]["kind"] !== "object") return undefined;
  const fields = named["type"]["fields"];
  return Array.isArray(fields) ? fields.filter(isRecord) : undefined;
}

/** A form body is a model whose fields are scalars or lists of scalars: nothing nested has a form encoding. */
function checkForm(operation: Record<string, unknown>, path: string, types: unknown, report: Report): void {
  if (operation["form"] !== true) report(`${path}.form`, "must be true");
  const body = operation["body"];
  const fields = isRecord(body) && body["kind"] === "ref" ? modelFields(types, body["name"]) : undefined;
  if (fields === undefined) {
    report(`${path}.form`, "needs a body that is a model");
    return;
  }
  for (const field of fields) {
    const type = field["type"];
    const item = isRecord(type) && type["kind"] === "list" ? type["item"] : type;
    if (!isScalar(item)) report(`${path}.form`, `field ${String(field["name"])} cannot be form-encoded: only scalars, enums and lists of them`);
  }
  if ("contentType" in operation) report(`${path}.contentType`, "a form body is always application/x-www-form-urlencoded");
}

function checkMultipartParts(operation: Record<string, unknown>, path: string, report: Report): void {
  if (primitiveName(operation["body"]) !== "multipart") report(`${path}.multipart`, "needs a multipart body");
  const track = createDuplicateTracker("multipart part", report);
  listAt(operation["multipart"], `${path}.multipart`, report).forEach((part, index) => {
    const at = `${path}.multipart[${index}]`;
    if (!isRecord(part)) {
      report(at, "must be an object");
      return;
    }
    if (isNonEmptyString(part["name"])) track(part["name"], `${at}.name`);
    else report(`${at}.name`, "must be a non-empty string");
    checkBoolean(part, "file", at, report);
    checkBoolean(part, "optional", at, report);
    checkOptionalText(part, "doc", at, report);
    if ("contentType" in part) {
      if (!isMediaType(part["contentType"])) report(`${at}.contentType`, "must be a media type such as text/csv");
      if (part["file"] !== true) report(`${at}.contentType`, "only a file part has a content type");
    }
  });
}

function checkBodyMedia(operation: Record<string, unknown>, path: string, report: Report): void {
  if (!("contentType" in operation)) return;
  if (!isMediaType(operation["contentType"])) report(`${path}.contentType`, "must be a media type such as application/merge-patch+json");
  if (!("body" in operation)) report(`${path}.contentType`, "needs a body");
  if (primitiveName(operation["body"]) === "multipart") report(`${path}.contentType`, "a multipart body sets its own Content-Type, with its boundary");
}

function checkAccept(operation: Record<string, unknown>, path: string, report: Report): void {
  if (!("accept" in operation)) return;
  const accept = operation["accept"];
  if (!isMediaType(accept) && accept !== "*/*") {
    report(`${path}.accept`, "must be a media type such as text/csv");
    return;
  }
  if ("events" in operation) report(`${path}.accept`, "an event stream is always text/event-stream");
  if (!("returns" in operation)) report(`${path}.accept`, "needs a result (returns)");
  const returns = primitiveName(operation["returns"]);
  const json = accept !== "*/*" && isJsonMediaType(accept);
  if (!json && "returns" in operation && returns !== "string" && returns !== "bytes" && returns !== "stream") {
    report(`${path}.accept`, `${accept} is not JSON: the result must be a string, bytes or a stream`);
  }
}

function checkResponseHeaders(operation: Record<string, unknown>, path: string, context: TypeContext): void {
  const track = createDuplicateTracker("response header", context.report);
  const seen = new Set<string>();
  listAt(operation["responseHeaders"], `${path}.responseHeaders`, context.report).forEach((header, index) => {
    const at = `${path}.responseHeaders[${index}]`;
    if (!isRecord(header)) {
      context.report(at, "must be an object");
      return;
    }
    const name = header["name"];
    if (typeof name === "string" && IDENTIFIER.test(name)) track(name, `${at}.name`);
    else context.report(`${at}.name`, "must be an identifier");
    const wire = "wire" in header ? header["wire"] : name;
    if (typeof wire !== "string" || !HEADER_TOKEN.test(wire)) context.report(`${at}.wire`, "must be a header name");
    else if (seen.has(wire.toLowerCase())) context.report(`${at}.wire`, `header ${wire} is listed twice`);
    else seen.add(wire.toLowerCase());
    checkTypeNode(header["type"], `${at}.type`, context);
    if (!isScalar(header["type"])) context.report(`${at}.type`, "a response header is a string, int, int64, number, bool, decimal, datetime or an enum");
    checkBoolean(header, "optional", at, context.report);
    checkOptionalText(header, "doc", at, context.report);
  });
}

/** Everything about an operation's media types, form and multipart bodies, optional result and response headers. */
export function checkOperationHttp(operation: Record<string, unknown>, path: string, types: unknown, context: TypeContext): void {
  const { report } = context;
  const method = operation["method"];
  if (method === "HEAD") {
    for (const key of ["body", "returns", "events"]) {
      if (key in operation) report(`${path}.${key}`, "a HEAD request has no body and its response has none");
    }
  }
  if ("form" in operation) checkForm(operation, path, types, report);
  if ("multipart" in operation) checkMultipartParts(operation, path, report);
  checkBodyMedia(operation, path, report);
  checkAccept(operation, path, report);
  if ("returnsOptional" in operation) {
    if (operation["returnsOptional"] !== true) report(`${path}.returnsOptional`, "must be true");
    if (!("returns" in operation)) report(`${path}.returnsOptional`, "needs a result (returns)");
    for (const key of ["paginate", "wait"]) {
      if (key in operation) report(`${path}.returnsOptional`, `a result that may be absent cannot be used with ${key}`);
    }
    if (operation["returnsNullable"] === true) report(`${path}.returnsOptional`, "a result is either optional (no content) or nullable (a null body), not both");
  }
  if (operation["returnsNullable"] === true && "accept" in operation && isMediaType(operation["accept"]) && !isJsonMediaType(operation["accept"]) && primitiveName(operation["returns"]) === "string") {
    report(`${path}.returnsNullable`, "a text result cannot be null");
  }
  if ("responseHeaders" in operation) checkResponseHeaders(operation, path, context);
}
