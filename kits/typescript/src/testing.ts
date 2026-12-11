// sdkloom TypeScript kit: test helpers shipped inside every generated SDK.

import type { Clock } from "./context.ts";
import { collectBytes, HttpResponse, parseJson, type HeaderList, type HttpRequest } from "./http.ts";
import { encodeJson, type Decoder } from "./models.ts";
import { encodeEvents, type ServerSentEvent } from "./sse.ts";
import type { SendOptions } from "./transport.ts";

// @block       testing.mock_transport
// @summary     A transport for tests: answers requests from routes registered by method and path template, records every call and fails requests no route answers.
// @versions    >=18
// @source      [1] https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Statements/async_function
// @quote       [1] "The async function declaration creates a binding of a new async function to a given name."
// @retrieved   2026-12-05
// @tests       tests/testing.test.ts
// @requirement SDKL-MOCK-001
export interface MockReply {
  readonly status: number;
  readonly json?: unknown;
  readonly body?: Uint8Array;
  readonly headers?: HeaderList;
}

export type MockAnswer = MockReply | Error;
export type RequestPredicate = (request: HttpRequest) => boolean;

function pathOf(url: string): string {
  return url.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+/i, "").split("?")[0] ?? "";
}

function escapeForRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export class MockRoute {
  readonly method: string;
  readonly template: string;
  readonly #transport: MockTransport;
  readonly #pattern: RegExp;
  readonly #predicate: RequestPredicate;
  readonly #answers: MockAnswer[] = [];
  readonly #calls: HttpRequest[] = [];

  constructor(transport: MockTransport, method: string, template: string, predicate: RequestPredicate = () => true) {
    this.#transport = transport;
    this.method = method;
    this.template = template;
    this.#predicate = predicate;
    // {name} matches one segment, {+name} one or more.
    const parts = template.split(/(\{[^{}]+\})/);
    this.#pattern = new RegExp(`^${parts.map((part, index) => (index % 2 === 0 ? escapeForRegExp(part) : part.startsWith("{+") ? ".+" : "[^/]+")).join("")}$`);
  }

  matches(request: HttpRequest): boolean {
    return request.method === this.method && this.#pattern.test(pathOf(request.url)) && this.#predicate(request);
  }

  /** Adds an answer. Answers are used in order; the last one repeats. */
  reply(answer: MockAnswer): this {
    this.#answers.push(answer);
    return this;
  }

  /** A new route for the same operation that only answers requests matching `predicate`. */
  narrow(predicate: RequestPredicate): MockRoute {
    return this.#transport.route(this.method, this.template, predicate);
  }

  get calls(): readonly HttpRequest[] {
    return [...this.#calls];
  }

  /** Whether the route has an answer yet. */
  get answered(): boolean {
    return this.#answers.length > 0;
  }

  answer(request: HttpRequest): MockAnswer {
    this.#calls.push(request);
    const answer = this.#answers[Math.min(this.#calls.length, this.#answers.length) - 1];
    if (answer === undefined) throw new Error(`mock for ${this.method} ${this.template} has no answer`);
    return answer;
  }
}

export class MockTransport {
  readonly #routes: MockRoute[] = [];
  readonly #calls: HttpRequest[] = [];

  route(method: string, template: string, predicate?: RequestPredicate): MockRoute {
    const route = new MockRoute(this, method, template, predicate);
    this.#routes.push(route);
    return route;
  }

  get calls(): readonly HttpRequest[] {
    return [...this.#calls];
  }

  /**
   * The Transport function; routes added later take priority, and a route with answers beats one without, so a mock for
   * /users/me still answers when /users/{id} (registered later, with no answer yet) matches too.
   */
  readonly send = async (incoming: HttpRequest, _options: SendOptions): Promise<HttpResponse> => {
    // A stream body is read here, as a server would, so calls show the bytes that were sent.
    const request = incoming.body === undefined || incoming.body instanceof Uint8Array ? incoming : incoming.withBody(await collectBytes(incoming.body));
    this.#calls.push(request);
    const matching = [...this.#routes].reverse().filter((candidate) => candidate.matches(request));
    const route = matching.find((candidate) => candidate.answered) ?? matching[0];
    if (route === undefined) throw new Error(`no mock for ${request.method} ${pathOf(request.url)}`);
    const answer = route.answer(request);
    if (answer instanceof Error) throw answer;
    const body = answer.body ?? (answer.json === undefined ? new Uint8Array() : encodeJson(answer.json));
    const headers: HeaderList = [...(answer.json === undefined ? [] : [["content-type", "application/json"] as const]), ...(answer.headers ?? [])];
    return new HttpResponse(answer.status, headers, body);
  };
}
// @end

// @block       testing.operation_mock
// @summary     A typed mock for one operation: returns() checks values against the response type, fails() and throws() simulate errors, calls records requests.
// @versions    >=18
// @source      [1] https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/JSON/stringify
// @quote       [1] "The JSON.stringify() static method converts a JavaScript value to a JSON string, optionally replacing values if a replacer function is specified or optionally including only the specified properties if a replacer array is specified."
// @retrieved   2026-12-05
// @tests       tests/testing.test.ts
// @requirement SDKL-MOCK-002
export class OperationMock<R> {
  readonly #name: string;
  readonly #route: MockRoute;
  readonly #decode: Decoder<unknown> | undefined;
  readonly #events: boolean;
  readonly #text: boolean;
  readonly #encode: ((value: never) => unknown) | undefined;

  /**
   * For an event stream, R is the list of events to send and decode checks each event's data. `encode` turns the
   * value (or each event's data) into the JSON the server sends, when fields are sent under other names.
   */
  constructor(name: string, route: MockRoute, decode?: Decoder<unknown>, kind?: "events" | "text", encode?: (value: never) => unknown) {
    this.#name = name;
    this.#route = route;
    this.#decode = decode;
    this.#events = kind === "events";
    this.#text = kind === "text";
    this.#encode = encode;
  }

  #wire(value: unknown): unknown {
    return this.#encode === undefined ? value : this.#encode(value as never);
  }

  /** Answers with a success; the value is checked against the operation's response type first. */
  returns(value: R): this {
    if (this.#events) {
      const events = (value as readonly ServerSentEvent<unknown>[]).map((event) => ({ ...event, data: this.#wire(event.data) }));
      const decode = this.#decode;
      if (decode !== undefined) events.forEach((event) => decode(parseJson(new TextDecoder().decode(encodeJson(event.data)) || "null"), "$"));
      this.#route.reply({ status: 200, body: new TextEncoder().encode(encodeEvents(events)), headers: [["content-type", "text/event-stream"]] });
      return this;
    }
    if (value === undefined) {
      // An optional result that is absent: 204 No Content.
      this.#route.reply({ status: 204 });
      return this;
    }
    if (this.#text) {
      this.#route.reply({ status: 200, body: new TextEncoder().encode(value as string), headers: [["content-type", "text/plain; charset=utf-8"]] });
      return this;
    }
    if (value instanceof Uint8Array) {
      this.#route.reply({ status: 200, body: value });
      return this;
    }
    const wire = this.#wire(value);
    if (this.#decode !== undefined) this.#decode(parseJson(new TextDecoder().decode(encodeJson(wire)) || "null"), "$");
    this.#route.reply({ status: 200, json: wire });
    return this;
  }

  /** Answers with an HTTP error status and an optional JSON body. */
  fails(status: number, body?: unknown): this {
    this.#route.reply({ status, ...(body === undefined ? {} : { json: body }) });
    return this;
  }

  /** Makes the call fail without a response, e.g. a network error or a timeout. */
  throws(error: Error): this {
    this.#route.reply(error);
    return this;
  }

  /** Reads naturally between answers: mock.op.fails(503).then.returns(value). */
  get then(): this {
    return this;
  }

  /** A mock for the same operation that only answers requests matching `predicate`. */
  when(predicate: RequestPredicate): OperationMock<R> {
    return new OperationMock(this.#name, this.#route.narrow(predicate), this.#decode, this.#events ? "events" : this.#text ? "text" : undefined, this.#encode);
  }

  get calls(): readonly HttpRequest[] {
    return this.#route.calls;
  }

  get name(): string {
    return this.#name;
  }
}
// @end

// @block       testing.fake_clock
// @summary     A clock for tests that moves only when slept or advanced, so retries and expiries run instantly.
// @versions    >=18
// @source      [1] https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Date/now
// @quote       [1] "The Date.now() static method returns the number of milliseconds elapsed since the epoch, which is defined as the midnight at the beginning of January 1, 1970, UTC."
// @retrieved   2026-12-05
// @tests       tests/testing.test.ts
// @requirement SDKL-MOCK-002
export class FakeClock implements Clock {
  #now: number;

  constructor(start = 0) {
    this.#now = start;
  }

  now(): number {
    return this.#now;
  }

  async sleep(ms: number): Promise<void> {
    this.#now += ms;
  }

  advance(ms: number): void {
    this.#now += ms;
  }
}
// @end
