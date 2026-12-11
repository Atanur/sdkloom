// testMiddleware(): runs one middleware in TypeScript with a scripted next(), a fake clock and state, and records
// everything it did — the quickest way to test a middleware before it is transpiled to other languages.

import type { JsonFields, MiddlewareContext, MiddlewareDef, SdkInfo, SdkRequest, SdkResponse, State } from "./middleware.ts";

type HeaderPair = readonly [string, string];

/** A scripted response: JSON (sent with content-type application/json) or plain text. */
export interface Answer {
  readonly status: number;
  readonly headers?: readonly HeaderPair[];
  readonly json?: unknown;
  readonly text?: string;
}

export interface TestMiddlewareOptions {
  readonly config?: Readonly<Record<string, unknown>>;
  readonly request?: { readonly method?: string; readonly url?: string; readonly headers?: readonly HeaderPair[]; readonly body?: string };
  /** Answers for next(), in order; the last one repeats. */
  readonly answers?: readonly Answer[];
  /** Answers for ctx.send(), in order; the last one repeats. */
  readonly sendAnswers?: readonly Answer[];
  readonly sdk?: SdkInfo;
  readonly operation?: { readonly name: string; readonly method: string; readonly path: string };
  /** Continue from an earlier run: its clock and state carry over. */
  readonly after?: MiddlewareRun;
  /** Moves the clock forward before this run. */
  readonly advanceMs?: number;
}

export interface RecordedEvent {
  readonly name: string;
  readonly fields: Readonly<Record<string, unknown>>;
}

export interface MiddlewareRun {
  readonly response: SdkResponse | undefined;
  readonly error: unknown;
  /** Requests the middleware passed to next(). */
  readonly requests: readonly SdkRequest[];
  /** Requests the middleware sent itself with ctx.send(). */
  readonly sent: readonly SdkRequest[];
  readonly events: readonly RecordedEvent[];
  /** Fake clock reading after the run, in milliseconds. */
  readonly clock: number;
  readonly state: State;
}

class TestRequest implements SdkRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: readonly HeaderPair[];
  /** The body a middleware set with withBody, as text. */
  readonly body: string | undefined;

  constructor(method: string, url: string, headers: readonly HeaderPair[], body?: string) {
    this.method = method;
    this.url = url;
    this.headers = headers;
    this.body = body;
  }

  header(name: string): string | undefined {
    return this.headers.find(([candidate]) => candidate.toLowerCase() === name.toLowerCase())?.[1];
  }

  withHeader(name: string, value: string): SdkRequest {
    return new TestRequest(this.method, this.url, [...this.headers.filter(([candidate]) => candidate.toLowerCase() !== name.toLowerCase()), [name, value]], this.body);
  }

  withoutHeader(name: string): SdkRequest {
    return new TestRequest(this.method, this.url, this.headers.filter(([candidate]) => candidate.toLowerCase() !== name.toLowerCase()), this.body);
  }

  withUrl(url: string): SdkRequest {
    return new TestRequest(this.method, url, this.headers, this.body);
  }

  withBody(body: string): SdkRequest {
    return new TestRequest(this.method, this.url, this.headers, body);
  }

  text(): string {
    return this.body ?? "";
  }
}

function respond(answer: Answer): SdkResponse {
  const text = answer.json === undefined ? (answer.text ?? "") : JSON.stringify(answer.json);
  const headers: HeaderPair[] = [...(answer.json === undefined ? [] : [["content-type", "application/json"] as const]), ...(answer.headers ?? [])];
  return {
    status: answer.status,
    headers,
    header: (name) => headers.find(([candidate]) => candidate.toLowerCase() === name.toLowerCase())?.[1],
    text: async () => text,
    // Like the kits: an empty body is no value; a field read on it fails as in JavaScript.
    json: async () => (text === "" ? undefined : JSON.parse(text)) as JsonFields,
  };
}

function script(answers: readonly Answer[], what: string): () => SdkResponse {
  let index = 0;
  return () => {
    const answer = answers[Math.min(index, answers.length - 1)];
    index += 1;
    if (answer === undefined) throw new Error(`no answer left for ${what}; pass ${what === "next" ? "answers" : "sendAnswers"}`);
    return respond(answer);
  };
}

function createTestState(now: () => number): State {
  const entries = new Map<string, { readonly value: unknown; readonly expiresAt: number | undefined }>();
  const get = (key: string): unknown => {
    const entry = entries.get(key);
    if (entry === undefined || (entry.expiresAt !== undefined && now() >= entry.expiresAt)) return undefined;
    return entry.value;
  };
  const set = (key: string, value: unknown, options?: { readonly ttlMs?: number }): void =>
    void entries.set(key, { value, expiresAt: options?.ttlMs === undefined ? undefined : now() + options.ttlMs });
  return {
    get,
    set,
    setIfAbsent: (key, value, options) => {
      if (get(key) !== undefined) return false;
      set(key, value, options);
      return true;
    },
    delete: (key) => void entries.delete(key),
    deleteIf: (key, expected) => {
      if (get(key) === expected) entries.delete(key);
    },
  };
}

interface Shared {
  readonly time: { value: number };
  readonly state: State;
}

/** Clock and state of each run, so a later run can continue from it with `after`. */
const shared = new WeakMap<MiddlewareRun, Shared>();

export async function testMiddleware(definition: MiddlewareDef, options: TestMiddlewareOptions = {}): Promise<MiddlewareRun> {
  const earlier = options.after === undefined ? undefined : shared.get(options.after);
  const time = earlier?.time ?? { value: 0 };
  time.value += options.advanceMs ?? 0;
  const clock = { now: () => time.value, sleep: async (ms: number) => void (time.value += ms) };
  const state = earlier?.state ?? createTestState(() => time.value);
  const requests: SdkRequest[] = [];
  const sent: SdkRequest[] = [];
  const events: RecordedEvent[] = [];
  const nextAnswer = script(options.answers ?? [], "next");
  const sendAnswer = script(options.sendAnswers ?? [], "ctx.send");
  const ctx: MiddlewareContext<unknown> = {
    config: options.config ?? {},
    operation: options.operation ?? { name: "testOperation", method: options.request?.method ?? "GET", path: "/test" },
    sdk: options.sdk ?? { name: "test-sdk", version: "0.0.0", language: "typescript" },
    clock,
    state,
    emit: (name, fields) => void events.push({ name, fields }),
    request: (method, url) => new TestRequest(method, url, []),
    send: async (request) => {
      sent.push(request);
      return sendAnswer();
    },
  };
  const next = async (request: SdkRequest): Promise<SdkResponse> => {
    requests.push(request);
    return nextAnswer();
  };
  const request = new TestRequest(options.request?.method ?? "GET", options.request?.url ?? "https://api.test/resource", options.request?.headers ?? [], options.request?.body);
  let response: SdkResponse | undefined;
  let error: unknown;
  try {
    response = (await (definition.fn as (req: SdkRequest, next: unknown, ctx: unknown) => Promise<SdkResponse>)(request, next, ctx)) ?? undefined;
  } catch (caught: unknown) {
    error = caught;
  }
  const run: MiddlewareRun = { response, error, requests, sent, events, clock: time.value, state };
  shared.set(run, { time, state });
  return run;
}
