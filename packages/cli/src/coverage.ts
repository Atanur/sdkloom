// API surface coverage, reported in three separate dimensions:
//   operations      – no scenario calls it and no test calls client.<op>(…) / client.raw.<op>(…) (any language's spelling:
//                     getOrder, get_order);
//   error statuses  – the operation declares an error status that no scenario answers with and no test mocks with
//                     .fails(<status>) on a test that calls the operation;
//   error bodies    – an error with a typed body whose decoding is never exercised: no scenario answers with a body and
//                     expects that error, and no test mocks .fails(<status>, <body>).
// Errors declared identically (same status, name and body type) by several operations are one shared mapping: exercising it
// through any one of those operations counts for all of them, so a common 401/403/404/429 is tested once, not per operation.
// Comment lines are ignored.

import { canonicalJson } from "@sdkloom/codegen";
import type { ErrorResponse, Ir } from "@sdkloom/ir";
import { answersOf, type LoadedScenario, type Scenario } from "./scenarios.ts";

export interface TestSource {
  readonly file: string;
  readonly text: string;
}

/** One error definition, shared by every operation that declares it identically. */
export interface ErrorMapping {
  readonly status: number;
  readonly name: string;
  /** The operations declaring this error, sorted. More than one means the definition is shared. */
  readonly operations: readonly string[];
  /** The error has a typed body, so decoding it is something to test. */
  readonly decodesBody: boolean;
  /** A scenario or test provokes this status through one of its operations. */
  readonly statusTested: boolean;
  /** A scenario or test provokes this error with a body through one of its operations. */
  readonly bodyTested: boolean;
}

export interface Coverage {
  readonly operations: number;
  readonly untestedOperations: readonly string[];
  /** Declared (operation, status) pairs, before shared definitions are grouped. */
  readonly declaredErrors: number;
  readonly errorMappings: readonly ErrorMapping[];
}

function spellings(name: string): string[] {
  const snake = name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
  return [...new Set([name, snake])];
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function withoutComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((line) => !/^\s*(\/\/|#)/.test(line))
    .join("\n");
}

function calls(text: string, name: string): boolean {
  return spellings(name).some((spelling) => new RegExp(`\\bclient\\s*\\.\\s*(?:raw(?:\\(\\))?\\s*\\.\\s*)?${escape(spelling)}\\s*\\(`).test(text));
}

/** `.fails(<status>` on the operation's mock; `body` also requires a body argument (not an empty one: None, null, undefined, nil). */
function mocksFailure(text: string, name: string, status: number, body: boolean): boolean {
  const tail = body ? `\\s*,\\s*(?!(?:None|null|undefined|nil)\\b)[^\\s)]` : "\\b";
  return spellings(name).some((spelling) => new RegExp(`\\b${escape(spelling)}\\b(?:\\(\\))?(?:[^;\\n]*?)\\.fails\\(\\s*${status}${tail}`).test(text));
}

function scenarioAnswers(scenario: Scenario, operation: string, error: ErrorResponse): { readonly status: boolean; readonly body: boolean } {
  if (scenario.call.op !== operation) return { status: false, body: false };
  const answers = answersOf(scenario).filter((answer) => answer.status === error.status);
  return {
    status: answers.length > 0,
    body: scenario.expect.error === error.name && answers.some((answer) => answer.json !== undefined || answer.text !== undefined),
  };
}

function mappingKey(error: ErrorResponse): string {
  return `${error.status}|${error.name}|${canonicalJson(error.type ?? null)}`;
}

export function apiCoverage(ir: Ir, scenarios: readonly LoadedScenario[], sources: readonly TestSource[]): Coverage {
  const tests = sources.map((source) => ({ ...source, text: withoutComments(source.text) }));
  const valid = scenarios.flatMap((entry) => (entry.scenario === undefined ? [] : [entry.scenario]));
  const untestedOperations = ir.operations
    .filter((operation) => !valid.some((scenario) => scenario.call.op === operation.name) && !tests.some((source) => calls(source.text, operation.name)))
    .map((operation) => operation.name)
    .sort();

  const grouped = new Map<string, { error: ErrorResponse; operations: string[]; statusTested: boolean; bodyTested: boolean }>();
  let declaredErrors = 0;
  for (const operation of ir.operations) {
    for (const error of operation.errors) {
      declaredErrors += 1;
      const answers = valid.map((scenario) => scenarioAnswers(scenario, operation.name, error));
      const called = tests.filter((source) => calls(source.text, operation.name));
      const status = answers.some((answer) => answer.status) || called.some((source) => mocksFailure(source.text, operation.name, error.status, false));
      const body = answers.some((answer) => answer.body) || called.some((source) => mocksFailure(source.text, operation.name, error.status, true));
      const key = mappingKey(error);
      const known = grouped.get(key);
      if (known === undefined) grouped.set(key, { error, operations: [operation.name], statusTested: status, bodyTested: body });
      else grouped.set(key, { ...known, operations: [...known.operations, operation.name], statusTested: known.statusTested || status, bodyTested: known.bodyTested || body });
    }
  }
  const errorMappings = [...grouped.values()]
    .map(({ error, operations, statusTested, bodyTested }) => ({ status: error.status, name: error.name, operations: [...new Set(operations)].sort(), decodesBody: error.type !== undefined, statusTested, bodyTested }))
    .sort((a, b) => a.status - b.status || a.name.localeCompare(b.name) || a.operations[0]!.localeCompare(b.operations[0]!));
  return { operations: ir.operations.length, untestedOperations, declaredErrors, errorMappings };
}

/** "getOrder 404 NotFound", or for a shared definition "404 NotFound (shared by 3 operations: test it once, e.g. through getOrder)". */
export function describeMapping(mapping: ErrorMapping): string {
  const [first = ""] = mapping.operations;
  if (mapping.operations.length === 1) return `${first} ${mapping.status} ${mapping.name}`;
  return `${mapping.status} ${mapping.name} (shared by ${mapping.operations.length} operations: ${mapping.operations.join(", ")}; test it once, e.g. through ${first})`;
}

export function renderCoverage(coverage: Coverage): string[] {
  const mappings = coverage.errorMappings;
  const withBody = mappings.filter((mapping) => mapping.decodesBody);
  const untestedStatuses = mappings.filter((mapping) => !mapping.statusTested);
  const untestedBodies = withBody.filter((mapping) => !mapping.bodyTested);
  const summary = [
    `${coverage.operations - coverage.untestedOperations.length}/${coverage.operations} operations`,
    `${mappings.length - untestedStatuses.length}/${mappings.length} error statuses`,
    `${withBody.length - untestedBodies.length}/${withBody.length} error bodies`,
  ];
  return [
    `API coverage: ${summary.join(", ")}`,
    ...(coverage.untestedOperations.length === 0 ? [] : [`  untested operations: ${coverage.untestedOperations.join(", ")}`]),
    ...(coverage.declaredErrors > mappings.length ? [`  ${coverage.declaredErrors} declared errors form ${mappings.length} distinct definitions; one that several operations share is tested once, through any of them`] : []),
    ...(untestedStatuses.length === 0 ? [] : [`  untested error statuses: ${untestedStatuses.map(describeMapping).join("; ")}`]),
    ...(untestedBodies.length === 0 ? [] : [`  untested error-body decoding: ${untestedBodies.map(describeMapping).join("; ")}`]),
  ];
}
