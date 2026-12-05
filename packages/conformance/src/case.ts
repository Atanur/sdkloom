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
}

function checkExpectedRequest(value: unknown, report: Report): void {
  if (!isRecord(value)) {
    report("expectRequest", "must be an object");
    return;
  }
  checkOneOf(value["method"], METHODS, "expectRequest.method", report);
  const path = value["path"];
  if (typeof path !== "string" || !path.startsWith("/")) report("expectRequest.path", "must start with /");
  checkStringMap(value, "query", "expectRequest", report);
  checkStringMap(value, "headers", "expectRequest", report);
}

function checkResponse(value: unknown, report: Report): void {
  if (!isRecord(value)) {
    report("respond", "must be an object");
    return;
  }
  const status = value["status"];
  if (typeof status !== "number" || !Number.isInteger(status) || status < MIN_STATUS || status > MAX_STATUS) {
    report("respond.status", `must be an integer from ${MIN_STATUS} to ${MAX_STATUS}`);
  }
  checkStringMap(value, "headers", "respond", report);
}

function checkExpectation(value: unknown, report: Report): void {
  if (!isRecord(value)) {
    report("expect", "must be an object");
    return;
  }
  const hasEquals = "equals" in value;
  const hasError = "error" in value;
  if (hasEquals === hasError) {
    report("expect", "must have exactly one of equals or error");
  } else if (hasError && !isNonEmptyString(value["error"])) {
    report("expect.error", "must be a non-empty string");
  }
}

/** Returns sorted "<path>: <message>" issues; empty means the case is valid. */
export function validateCase(value: unknown): string[] {
  if (!isRecord(value)) return ["$: must be an object"];
  return collect((report) => {
    if (typeof value["id"] !== "string" || !CASE_ID.test(value["id"])) report("id", "must look like 0001-short-name");
    if (!isNonEmptyString(value["name"])) report("name", "must be a non-empty string");
    checkOneOf(value["level"], LEVELS, "level", report);
    checkRequirements(value["requirements"], report);
    checkCall(value["call"], report);
    if ("expectRequest" in value) checkExpectedRequest(value["expectRequest"], report);
    checkResponse(value["respond"], report);
    checkExpectation(value["expect"], report);
  });
}
