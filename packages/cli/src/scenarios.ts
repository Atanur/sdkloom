// JSON scenarios: loading them and judging what a generated SDK did against what the scenario expects.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson } from "@sdkloom/codegen";
import { validateCase } from "@sdkloom/conformance";
import { listFiles } from "./io.ts";

export interface ExpectedRequest {
  readonly method: string;
  readonly path: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly json?: unknown;
}

export interface Answer {
  readonly status: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly json?: unknown;
}

export interface Scenario {
  readonly id: string;
  readonly name: string;
  readonly config?: Readonly<Record<string, unknown>>;
  /** all: iterate every page of a paginated operation; the result is the list of items. */
  readonly call: { readonly op: string; readonly args: Readonly<Record<string, unknown>>; readonly all?: boolean };
  /** The first request. */
  readonly expectRequest?: ExpectedRequest;
  /** Every request, in order. */
  readonly expectRequests?: readonly ExpectedRequest[];
  /** One answer, or answers in order (the last repeats). */
  readonly respond: Answer | readonly Answer[];
  readonly expect: { readonly equals?: unknown; readonly error?: string };
}

/** The answers a harness serves, in order; the last one repeats. */
export function answersOf(scenario: Scenario): readonly Answer[] {
  return Array.isArray(scenario.respond) ? scenario.respond : [scenario.respond as Answer];
}

/** A scenario file: either a valid scenario or the reasons it is invalid. */
export interface LoadedScenario {
  readonly id: string;
  readonly name: string;
  readonly scenario?: Scenario;
  readonly issues: readonly string[];
}

/** What the server received, as seen by any language's harness. Header names are lower case. */
export interface Received {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string | readonly string[] | undefined>>;
  readonly body: string;
}

export type CallOutcome =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: string; readonly message: string };

export interface Observation {
  /** The first request. */
  readonly received?: Received;
  /** Every request, in order (harnesses that serve several answers report them). */
  readonly requests?: readonly Received[];
  readonly outcome: CallOutcome;
}

export function loadScenarios(root: string, dir: string): LoadedScenario[] {
  return listFiles(join(root, dir))
    .filter((path) => path.endsWith(".json"))
    .map((path) => {
      const id = path.replace(/\.json$/, "");
      const value: unknown = JSON.parse(readFileSync(join(root, dir, path), "utf8"));
      const issues = validateCase(value);
      if (issues.length > 0) return { id, name: id, issues };
      const scenario = value as Scenario;
      return { id: scenario.id, name: scenario.name, scenario, issues: [] };
    });
}

export function sameJson(a: unknown, b: unknown): boolean {
  if (a === undefined || b === undefined) return a === b;
  return canonicalJson(a) === canonicalJson(b);
}

function requestProblems(expected: ExpectedRequest | undefined, received: Received | undefined, label = ""): string[] {
  if (expected === undefined) return [];
  if (received === undefined) return [`${label}no request reached the server`];
  const body: unknown = received.body === "" ? undefined : JSON.parse(received.body);
  return [
    ...(received.method === expected.method ? [] : [`expected a ${expected.method} request, got ${received.method}`]),
    ...(received.url === expected.path ? [] : [`expected path ${expected.path}, got ${received.url}`]),
    ...Object.entries(expected.headers ?? {})
      .filter(([name, value]) => received.headers[name.toLowerCase()] !== value)
      .map(([name, value]) => `expected header ${name}: ${value}, got ${String(received.headers[name.toLowerCase()])}`),
    ...(expected.json === undefined || sameJson(body, expected.json) ? [] : [`expected request body ${JSON.stringify(expected.json)}, got ${received.body}`]),
  ].map((problem) => `${label}${problem}`);
}

function resultProblems(expect: Scenario["expect"], outcome: CallOutcome): string[] {
  if (expect.error !== undefined) {
    if (outcome.ok) return [`expected error ${expect.error}, got a result`];
    return outcome.error === expect.error ? [] : [`expected error ${expect.error}, got ${outcome.error}`];
  }
  if (!outcome.ok) return [`expected a result, got ${outcome.error}: ${outcome.message}`];
  return sameJson(outcome.value ?? null, expect.equals) ? [] : [`expected result ${JSON.stringify(expect.equals)}, got ${JSON.stringify(outcome.value ?? null)}`];
}

export function judge(scenario: Scenario, observation: Observation): string[] {
  const all = scenario.expectRequests ?? [];
  const requests = observation.requests ?? (observation.received === undefined ? [] : [observation.received]);
  const counted = all.length === 0 || requests.length === all.length ? [] : [`expected ${all.length} requests, got ${requests.length}`];
  return [
    ...requestProblems(scenario.expectRequest, observation.received ?? requests[0]),
    ...counted,
    ...all.flatMap((expected, index) => requestProblems(expected, requests[index], `request ${index + 1}: `)),
    ...resultProblems(scenario.expect, observation.outcome),
  ];
}
