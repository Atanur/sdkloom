// JSON scenarios: loading them and judging what a generated SDK did against what the scenario expects.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson } from "@sdkloom/codegen";
import { validateCase } from "@sdkloom/conformance";
import { listFiles } from "./io.ts";

/** One part of a multipart/form-data body: a text field, or a file when it has a filename. */
export interface FormPart {
  readonly name: string;
  readonly value: string;
  readonly filename?: string;
  readonly contentType?: string;
}

export interface ExpectedRequest {
  readonly method: string;
  /** The request target. With `query`, the path alone (no query string); without it, the whole target including any query string. */
  readonly path: string;
  /** The query parameters, compared with the request's parsed query string independently of `path`. */
  readonly query?: Readonly<Record<string, string>>;
  readonly headers?: Readonly<Record<string, string>>;
  readonly json?: unknown;
  /** The parts of a multipart/form-data body, in order (the boundary is random, so the parts are compared). */
  readonly multipart?: readonly FormPart[];
}

/** The parts of a multipart/form-data body (RFC 7578), read with the boundary of its Content-Type; undefined if it is not one. */
export function parseMultipart(body: string, contentType: string | undefined): FormPart[] | undefined {
  const boundary = /boundary=("?)([^";]+)\1/.exec(contentType ?? "")?.[2];
  if (boundary === undefined || !/^multipart\/form-data/i.test(contentType ?? "")) return undefined;
  const sections = body.split(`--${boundary}`);
  if (sections.at(-1)?.startsWith("--") !== true) return undefined;
  return sections.slice(1, -1).map((section) => {
    const text = section.replace(/^\r\n/, "").replace(/\r\n$/, "");
    const split = text.indexOf("\r\n\r\n");
    const head = split < 0 ? text : text.slice(0, split);
    const value = split < 0 ? "" : text.slice(split + 4);
    const disposition = /^content-disposition:(.*)$/im.exec(head)?.[1] ?? "";
    const param = (name: string): string | undefined => new RegExp(`;\\s*${name}="([^"]*)"`, "i").exec(disposition)?.[1];
    const type = /^content-type:\s*(.*)$/im.exec(head)?.[1]?.trim();
    const filename = param("filename");
    return { name: param("name") ?? "", value, ...(filename === undefined ? {} : { filename }), ...(type === undefined ? {} : { contentType: type }) };
  });
}

export interface Answer {
  readonly status: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly json?: unknown;
  /** A body sent as it is, e.g. an event stream; give its content-type in headers. */
  readonly text?: string;
}

/** A request the API sent to the SDK's user: the SDK verifies its signature at `now` and reads its body. */
export interface WebhookCase {
  readonly name: string;
  readonly secret: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  /** Seconds since 1970. */
  readonly now: number;
}

export interface LogicCase {
  readonly name: string;
  readonly args: Readonly<Record<string, unknown>>;
}

export interface Scenario {
  readonly id: string;
  readonly name: string;
  readonly config?: Readonly<Record<string, unknown>>;
  /** A webhook case instead of a call: call and respond are then absent. */
  readonly webhook?: WebhookCase;
  /** A logic case: call the SDK's logic function `name` with `args`; call and respond are then absent. */
  readonly logic?: LogicCase;
  /** all: iterate every page of a paginated operation (the result is the list of items); wait: call <op>AndWait. */
  readonly call: { readonly op: string; readonly args: Readonly<Record<string, unknown>>; readonly all?: boolean; readonly wait?: boolean };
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

/** A scenario as the plan of a generated harness (Go, Rust, C#): the call, the answers, or the webhook to verify. */
export function harnessCase(scenario: Scenario): Record<string, unknown> {
  if (scenario.webhook !== undefined) return { id: scenario.id, webhook: scenario.webhook };
  if (scenario.logic !== undefined) return { id: scenario.id, logic: scenario.logic };
  return { id: scenario.id, op: scenario.call.op, args: scenario.call.args, all: scenario.call.all ?? false, wait: scenario.call.wait ?? false, config: scenario.config ?? {}, answers: answersOf(scenario) };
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
      const loaded = value as Scenario;
      // A webhook or logic case has no call or response; empty ones keep the rest of the pipeline uniform.
      const scenario: Scenario = loaded.webhook === undefined && loaded.logic === undefined ? loaded : { ...loaded, call: { op: "", args: {} }, respond: { status: 200 } };
      return { id: scenario.id, name: scenario.name, scenario, issues: [] };
    });
}

export function sameJson(a: unknown, b: unknown): boolean {
  if (a === undefined || b === undefined) return a === b;
  return canonicalJson(a) === canonicalJson(b);
}

/** The query string of a request target as a name/value map; a name sent twice keeps every value, joined by a comma. */
function queryOf(url: string): Record<string, string> {
  const query: Record<string, string> = {};
  const index = url.indexOf("?");
  if (index < 0) return query;
  for (const [name, value] of new URLSearchParams(url.slice(index + 1))) query[name] = name in query ? `${query[name]},${value}` : value;
  return query;
}

function queryProblems(expected: Readonly<Record<string, string>>, received: string): string[] {
  const actual = queryOf(received);
  return sameJson(actual, expected) ? [] : [`expected query ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`];
}

function requestProblems(expected: ExpectedRequest | undefined, received: Received | undefined, label = ""): string[] {
  if (expected === undefined) return [];
  if (received === undefined) return [`${label}no request reached the server`];
  const body = (): unknown => (received.body === "" ? undefined : JSON.parse(received.body));
  const contentType = received.headers["content-type"];
  const form = expected.multipart === undefined ? undefined : parseMultipart(received.body, Array.isArray(contentType) ? contentType[0] : (contentType as string | undefined));
  return [
    ...(received.method === expected.method ? [] : [`expected a ${expected.method} request, got ${received.method}`]),
    ...(expected.query === undefined
      ? received.url === expected.path
        ? []
        : [`expected path ${expected.path}, got ${received.url}`]
      : [
          ...(received.url.split("?")[0] === expected.path ? [] : [`expected path ${expected.path}, got ${received.url.split("?")[0]}`]),
          ...queryProblems(expected.query, received.url),
        ]),
    ...Object.entries(expected.headers ?? {})
      .filter(([name, value]) => received.headers[name.toLowerCase()] !== value)
      .map(([name, value]) => `expected header ${name}: ${value}, got ${String(received.headers[name.toLowerCase()])}`),
    ...(expected.json === undefined || sameJson(body(), expected.json) ? [] : [`expected request body ${JSON.stringify(expected.json)}, got ${received.body}`]),
    ...(expected.multipart === undefined || sameJson(form ?? null, expected.multipart) ? [] : [`expected form parts ${JSON.stringify(expected.multipart)}, got ${JSON.stringify(form ?? received.body)}`]),
  ].map((problem) => `${label}${problem}`);
}

/** Which operation a scenario called and with which statuses the server answered, to tell a failure where it happened. */
function contextOf(scenario: Scenario): string {
  if (scenario.call.op === "") return "";
  const statuses = answersOf(scenario).map((answer) => answer.status);
  return ` (operation ${scenario.call.op}, server responded ${statuses.join(", then ")})`;
}

function show(value: unknown): string {
  return JSON.stringify(value ?? null);
}

function resultProblems(scenario: Scenario, outcome: CallOutcome): string[] {
  const { expect } = scenario;
  const where = contextOf(scenario);
  if (expect.error !== undefined) {
    if (outcome.ok) return [`expected error ${expect.error}, got a result ${show(outcome.value)}${where}`];
    return outcome.error === expect.error ? [] : [`expected error ${expect.error}, got ${outcome.error}: ${outcome.message}${where}`];
  }
  if (!outcome.ok) return [`expected a result, got ${outcome.error}: ${outcome.message}${where}`];
  return sameJson(outcome.value ?? null, expect.equals) ? [] : [`expected result ${show(expect.equals)}, got ${show(outcome.value)}${where}`];
}

export function judge(scenario: Scenario, observation: Observation): string[] {
  const all = scenario.expectRequests ?? [];
  const requests = observation.requests ?? (observation.received === undefined ? [] : [observation.received]);
  const counted = all.length === 0 || requests.length === all.length ? [] : [`expected ${all.length} requests, got ${requests.length}`];
  return [
    ...requestProblems(scenario.expectRequest, observation.received ?? requests[0]),
    ...counted,
    ...all.flatMap((expected, index) => requestProblems(expected, requests[index], `request ${index + 1}: `)),
    ...resultProblems(scenario, observation.outcome),
  ];
}

function requestsOf(observation: Observation): readonly Received[] {
  return observation.requests ?? (observation.received === undefined ? [] : [observation.received]);
}

function contentTypeOf(received: Received): string | undefined {
  const value = received.headers["content-type"];
  return Array.isArray(value) ? value[0] : (value as string | undefined);
}

/** A request body as comparable data: a multipart body by its parts (its boundary is random), anything else as text. */
function bodyOf(received: Received): unknown {
  return parseMultipart(received.body, contentTypeOf(received)) ?? received.body;
}

/** How an async run differs from the blocking one of the same scenario: the outcome and every request (method, URL, body). */
export function observationDifferences(blocking: Observation, asynchronous: Observation): string[] {
  const before = requestsOf(blocking);
  const after = requestsOf(asynchronous);
  return [
    ...(sameJson(blocking.outcome, asynchronous.outcome) ? [] : [`the async outcome ${JSON.stringify(asynchronous.outcome)} differs from the blocking ${JSON.stringify(blocking.outcome)}`]),
    ...(before.length === after.length ? [] : [`the async client sent ${after.length} requests, the blocking one ${before.length}`]),
    ...before.flatMap((request, index) => {
      const other = after[index];
      if (other === undefined) return [];
      const same = request.method === other.method && request.url === other.url && sameJson(bodyOf(request), bodyOf(other));
      return same ? [] : [`async request ${index + 1} (${other.method} ${other.url}) differs from the blocking one (${request.method} ${request.url})`];
    }),
  ];
}
