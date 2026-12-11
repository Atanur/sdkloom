// Validates one conformance case file (docs/05-testing.md, part C).

import { checkOneOf, checkStringMap, collect, IDENTIFIER, isNonEmptyString, isRecord, LEVELS, METHODS, type Report } from "./checks.ts";

const CASE_ID = /^\d{4}-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MIN_STATUS = 100;
const MAX_STATUS = 599;

function checkRequirements(value: unknown, report: Report): void {
  if (!Array.isArray(value) || value.length === 0) {
    report("requirements", "must list at least one requirement");
    return;
  }
  value.forEach((entry: unknown, index) => {
    if (!isNonEmptyString(entry)) report(`requirements[${index}]`, "must be a non-empty string");
  });
}

function checkCall(value: unknown, report: Report): void {
  if (!isRecord(value)) {
    report("call", "must be an object");
    return;
  }
  if (typeof value["op"] !== "string" || !IDENTIFIER.test(value["op"])) report("call.op", "must be an identifier");
  if (!isRecord(value["args"])) report("call.args", "must be an object");
  if ("all" in value && typeof value["all"] !== "boolean") report("call.all", "must be a boolean");
  if ("wait" in value && typeof value["wait"] !== "boolean") report("call.wait", "must be a boolean");
}

function checkExpectedRequest(value: unknown, report: Report, at = "expectRequest"): void {
  if (!isRecord(value)) {
    report(at, "must be an object");
    return;
  }
  checkOneOf(value["method"], METHODS, `${at}.method`, report);
  const path = value["path"];
  if (typeof path !== "string" || !path.startsWith("/")) report(`${at}.path`, "must start with /");
  checkStringMap(value, "query", at, report);
  checkStringMap(value, "headers", at, report);
  if ("text" in value && typeof value["text"] !== "string") report(`${at}.text`, "must be the request body as a string");
  if ("form" in value) {
    const pairs = value["form"];
    if (!Array.isArray(pairs)) report(`${at}.form`, "must list the form's fields, in order");
    else {
      pairs.forEach((pair: unknown, index) => {
        if (!(isRecord(pair) && typeof pair["name"] === "string" && typeof pair["value"] === "string")) report(`${at}.form[${index}]`, "must have a string name and value");
      });
    }
  }
  if ("multipart" in value) {
    const parts = value["multipart"];
    if (!Array.isArray(parts)) report(`${at}.multipart`, "must list the form's parts");
    else {
      parts.forEach((part: unknown, index) => {
        const ok = isRecord(part) && typeof part["name"] === "string" && typeof part["value"] === "string" && ["filename", "contentType"].every((key) => !(key in part) || typeof part[key] === "string");
        if (!ok) report(`${at}.multipart[${index}]`, "must have a string name and value, and optionally a string filename and contentType");
      });
    }
  }
}

/** Every request, in order: for calls that send more than one (pagination, retries). */
function checkExpectedRequests(value: unknown, report: Report): void {
  if (!Array.isArray(value) || value.length === 0) {
    report("expectRequests", "must list at least one request");
    return;
  }
  value.forEach((entry: unknown, index) => checkExpectedRequest(entry, report, `expectRequests[${index}]`));
}

function checkOneResponse(value: unknown, report: Report, at: string): void {
  if (!isRecord(value)) {
    report(at, "must be an object");
    return;
  }
  const status = value["status"];
  if (typeof status !== "number" || !Number.isInteger(status) || status < MIN_STATUS || status > MAX_STATUS) {
    report(`${at}.status`, `must be an integer from ${MIN_STATUS} to ${MAX_STATUS}`);
  }
  checkStringMap(value, "headers", at, report);
  if ("text" in value && typeof value["text"] !== "string") report(`${at}.text`, "must be a string");
  if ("text" in value && "json" in value) report(at, "has either json or text, not both");
  // How the harness's server sends it (spec/resilience.md): late, in chunks, or cut short.
  const delay = value["delayMs"];
  if ("delayMs" in value && (typeof delay !== "number" || !Number.isInteger(delay) || delay < 0)) report(`${at}.delayMs`, "must be a whole number of milliseconds, 0 or more");
  ["chunked", "truncate"].forEach((key) => {
    if (key in value && typeof value[key] !== "boolean") report(`${at}.${key}`, "must be a boolean");
  });
  if (value["chunked"] === true && value["truncate"] === true) report(at, "is either chunked or truncated, not both");
}

/** One response, or a list answered in order (the last one repeats). */
function checkResponse(value: unknown, report: Report): void {
  if (!Array.isArray(value)) {
    checkOneResponse(value, report, "respond");
    return;
  }
  if (value.length === 0) report("respond", "must list at least one response");
  value.forEach((entry: unknown, index) => checkOneResponse(entry, report, `respond[${index}]`));
}

/** A logic case: the SDK's logic function `name` is called with `args` (its inputs by name); no request is made. */
function checkLogicCall(value: unknown, report: Report): void {
  if (!isRecord(value)) {
    report("logic", "must be an object");
    return;
  }
  if (typeof value["name"] !== "string" || !IDENTIFIER.test(value["name"])) report("logic.name", "must be an identifier");
  if (!isRecord(value["args"])) report("logic.args", "must be an object");
}

/** A webhook case: the SDK verifies and reads a request the API sent, instead of calling an operation. */
function checkWebhook(value: unknown, report: Report): void {
  if (!isRecord(value)) {
    report("webhook", "must be an object");
    return;
  }
  if (typeof value["name"] !== "string" || !IDENTIFIER.test(value["name"])) report("webhook.name", "must be an identifier");
  // One secret, or the current and previous ones (rotation).
  const secret = value["secret"];
  const secrets = Array.isArray(secret) ? secret : [secret];
  if (secrets.length === 0 || !secrets.every((item) => typeof item === "string")) report("webhook.secret", "must be a string, or a non-empty list of strings");
  if (typeof value["body"] !== "string") report("webhook.body", "must be a string");
  checkStringMap(value, "headers", "webhook", report);
  const now = value["now"];
  if (typeof now !== "number" || !Number.isInteger(now)) report("webhook.now", "must be the current time in whole seconds since 1970");
}

/**
 * The layers of a result a case can assert (docs: README, "Scenarios"): `wire` is the result re-encoded as the JSON an
 * HTTP body carries (`reply_to`), `decoded` the result as the SDK hands it to its user (`replyTo`); `equals` is the older name of `wire`.
 */
const RESULT_LAYERS = ["equals", "wire", "decoded"];

function checkExpectation(value: unknown, report: Report): void {
  if (!isRecord(value)) {
    report("expect", "must be an object");
    return;
  }
  // Presence, not truthiness: `equals: null` is a valid expectation (an operation without a result).
  const resultLayers = RESULT_LAYERS.filter((layer) => layer in value);
  const hasError = "error" in value;
  if (hasError === (resultLayers.length > 0)) {
    report("expect", "must have an error, or a result in wire and/or decoded (equals is the older name of wire), not both");
  } else if (hasError && !isNonEmptyString(value["error"])) {
    report("expect.error", "must be a non-empty string");
  }
  if ("equals" in value && "wire" in value) report("expect", "has both equals and wire, which are the same layer: use wire");
}

/** Returns sorted "<path>: <message>" issues; empty means the case is valid. */
export function validateCase(value: unknown): string[] {
  if (!isRecord(value)) return ["$: must be an object"];
  return collect((report) => {
    if (typeof value["id"] !== "string" || !CASE_ID.test(value["id"])) report("id", "must look like 0001-short-name");
    if (!isNonEmptyString(value["name"])) report("name", "must be a non-empty string");
    checkOneOf(value["level"], LEVELS, "level", report);
    checkRequirements(value["requirements"], report);
    if ("webhook" in value) {
      checkWebhook(value["webhook"], report);
    } else if ("logic" in value) {
      checkLogicCall(value["logic"], report);
    } else {
      checkCall(value["call"], report);
      if ("expectRequest" in value) checkExpectedRequest(value["expectRequest"], report);
      if ("expectRequests" in value) checkExpectedRequests(value["expectRequests"], report);
      checkResponse(value["respond"], report);
    }
    checkExpectation(value["expect"], report);
  });
}
