// API surface coverage: which operations and declared errors no scenario or test exercises.
// Tests are matched by name in each language's spelling (getOrder, get_order); a declared error counts when a
// scenario answers with its status or a test mocks the operation with .fails(<status>).

import type { Ir } from "@sdkloom/ir";
import type { LoadedScenario } from "./scenarios.ts";

export interface TestSource {
  readonly file: string;
  readonly text: string;
}

export interface Coverage {
  readonly operations: number;
  readonly errors: number;
  readonly untestedOperations: readonly string[];
  /** "getOrder 404 NotFound" */
  readonly untestedErrors: readonly string[];
}

function spellings(name: string): string[] {
  const snake = name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
  return [...new Set([name, snake])];
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function mentions(text: string, name: string): boolean {
  return spellings(name).some((spelling) => new RegExp(`(?:\\.|\\b)${escape(spelling)}\\b\\s*(?:\\(|\\.)`).test(text));
}

function mocksFailure(text: string, name: string, status: number): boolean {
  return spellings(name).some((spelling) => new RegExp(`\\b${escape(spelling)}\\b(?:\\(\\))?(?:[^;\\n]*?)\\.fails\\(\\s*${status}\\b`).test(text));
}

export function apiCoverage(ir: Ir, scenarios: readonly LoadedScenario[], tests: readonly TestSource[]): Coverage {
  const valid = scenarios.flatMap((entry) => (entry.scenario === undefined ? [] : [entry.scenario]));
  const untestedOperations = ir.operations
    .filter((operation) => !valid.some((scenario) => scenario.call.op === operation.name) && !tests.some((source) => mentions(source.text, operation.name)))
    .map((operation) => operation.name)
    .sort();
  const errors = ir.operations.flatMap((operation) => operation.errors.map((error) => ({ operation: operation.name, status: error.status, name: error.name })));
  const untestedErrors = errors
    .filter(
      (error) =>
        !valid.some((scenario) => scenario.call.op === error.operation && scenario.respond.status === error.status) &&
        !tests.some((source) => mocksFailure(source.text, error.operation, error.status)),
    )
    .map((error) => `${error.operation} ${error.status} ${error.name}`)
    .sort();
  return { operations: ir.operations.length, errors: errors.length, untestedOperations, untestedErrors };
}

export function renderCoverage(coverage: Coverage): string[] {
  return [
    `API coverage: ${coverage.operations - coverage.untestedOperations.length}/${coverage.operations} operations, ${coverage.errors - coverage.untestedErrors.length}/${coverage.errors} declared errors`,
    ...(coverage.untestedOperations.length === 0 ? [] : [`  untested operations: ${coverage.untestedOperations.join(", ")}`]),
    ...(coverage.untestedErrors.length === 0 ? [] : [`  untested errors: ${coverage.untestedErrors.join(", ")}`]),
  ];
}
