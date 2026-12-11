// sdkloom TypeScript kit: HTTP request and response values, URL building.

// @block       http.request
// @summary     An immutable HTTP request whose header names are matched case-insensitively.
// @versions    >=18
// @source      [1] https://www.rfc-editor.org/rfc/rfc9110#section-5.1
// @quote       [1] "Field names are case-insensitive"
// @retrieved   2026-12-05
// @tests       tests/http.test.ts
// @requirement SDKL-HTTP-001
export type HeaderList = readonly (readonly [string, string])[];
export type RequestBody = Uint8Array | AsyncIterable<Uint8Array>;

/** What every formatter writes in place of a secret value. */
export const REDACTED = "[REDACTED]";
/** The key Node's util.inspect (console.log) calls to format an object; other runtimes ignore it. */
export const INSPECT = Symbol.for("nodejs.util.inspect.custom");
// Headers that carry credentials; names are matched case-insensitively.
const SENSITIVE_HEADERS: ReadonlySet<string> = new Set(["authorization", "cookie", "set-cookie", "proxy-authorization", "x-api-key"]);

/** The headers with the value of every credential header replaced by "[REDACTED]"; the others show as they are. */
export function redactHeaders(headers: HeaderList): HeaderList {
  return headers.map(([name, value]): readonly [string, string] => [name, SENSITIVE_HEADERS.has(name.toLowerCase()) ? REDACTED : value]);
}

export function findHeader(headers: HeaderList, name: string): string | undefined {
  const key = name.toLowerCase();
  return headers.find(([candidate]) => candidate.toLowerCase() === key)?.[1];
}

function withoutHeaderName(headers: HeaderList, name: string): HeaderList {
  const key = name.toLowerCase();
  return headers.filter(([candidate]) => candidate.toLowerCase() !== key);
}

export class HttpRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: HeaderList;
  readonly body: RequestBody | undefined;

  constructor(method: string, url: string, headers: HeaderList = [], body?: RequestBody) {
    this.method = method;
    this.url = url;
    this.headers = headers;
    this.body = body;
  }

  header(name: string): string | undefined {
    return findHeader(this.headers, name);
  }

  withHeader(name: string, value: string): HttpRequest {
    return new HttpRequest(this.method, this.url, [...withoutHeaderName(this.headers, name), [name, value]], this.body);
  }

  withoutHeader(name: string): HttpRequest {
    return new HttpRequest(this.method, this.url, withoutHeaderName(this.headers, name), this.body);
  }

  withUrl(url: string): HttpRequest {
    return new HttpRequest(this.method, url, this.headers, this.body);
  }

  /** A copy with another body; text is sent as UTF-8. */
  withBody(body: RequestBody | string | undefined): HttpRequest {
    return new HttpRequest(this.method, this.url, this.headers, typeof body === "string" ? new TextEncoder().encode(body) : body);
  }

  /** What console.log, JSON.stringify and String() show: no credential headers, no body. */
  toJSON(): { readonly method: string; readonly url: string; readonly headers: HeaderList } {
    return { method: this.method, url: this.url, headers: redactHeaders(this.headers) };
  }

  toString(): string {
    return `HttpRequest ${JSON.stringify(this.toJSON())}`;
  }

  [INSPECT](): unknown {
    return { class: "HttpRequest", ...this.toJSON() };
  }

  /** The body as UTF-8 text, "" without one; a streamed body cannot be read without consuming it, so it fails. */
  text(): string {
    if (this.body === undefined) return "";
    if (this.body instanceof Uint8Array) return new TextDecoder().decode(this.body);
    throw new Error("the request body is a stream; it cannot be read as text");
  }
}
// @end

// @block       http.stream
// @summary     A stream body is read as it is sent, never collected: a pull-based ReadableStream asks for the next chunk only when the previous one was taken. A body that is its own iterator (an async generator) can be read once; reading it again (a retry) is an error instead of an empty body.
// @versions    >=18
// @source      [1] https://developer.mozilla.org/en-US/docs/Web/API/ReadableStream/ReadableStream
// @quote       [1] "This method, also defined by the developer, will be called repeatedly when the stream's internal queue of chunks is not full, up until it reaches its high water mark."
// @source      [2] https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Iteration_protocols
// @quote       [2] "The async iterator and async iterable protocols"
// @retrieved   2026-12-11
// @tests       tests/stream.test.ts
// @requirement SDKL-HTTP-014
/** A stream body was read again after it had been sent: a one-shot stream (an async generator) cannot start over. */
export class StreamConsumedError extends Error {
  constructor() {
    super("a streamed body can be read once: pass a Uint8Array, or an AsyncIterable that starts over each time it is iterated, to send it again (a retry)");
    this.name = "StreamConsumedError";
  }
}

// One-shot streams (their own iterator) already started; a WeakSet lets them be collected.
const STARTED: WeakSet<object> = new WeakSet();

/** The body's iterator; a one-shot stream that was already started is refused instead of read as empty. */
export function iterateOnce(body: AsyncIterable<Uint8Array>): AsyncIterator<Uint8Array> {
  const iterator = body[Symbol.asyncIterator]();
  if ((iterator as unknown) !== body) return iterator;
  if (STARTED.has(body)) throw new StreamConsumedError();
  STARTED.add(body);
  return iterator;
}

/** A pull-based ReadableStream over a body: the next chunk is asked for only when the one before was taken. */
export function toReadableStream(body: AsyncIterable<Uint8Array>, onError: (error: unknown) => void): ReadableStream {
  const iterator = iterateOnce(body);
  return new ReadableStream({
    async pull(controller: ReadableStreamDefaultController): Promise<void> {
      try {
        const { done, value } = await iterator.next();
        if (done === true) controller.close();
        else controller.enqueue(value);
      } catch (error: unknown) {
        onError(error);
        controller.error(error);
      }
    },
    async cancel(): Promise<void> {
      await iterator.return?.();
    },
  });
}
// @end

// @block       http.response
// @summary     A received HTTP response whose body can be read as bytes, text or JSON any number of times, or chunk by chunk as it arrives when the transport streamed it. JSON integers beyond 2^53 are read as bigint so no digit is lost.
// @versions    >=18
// @source      [1] https://developer.mozilla.org/en-US/docs/Web/API/TextDecoder
// @quote       [1] "A decoder takes an array of bytes as input and returns a JavaScript string."
// @source      [2] https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/JSON/parse
// @quote       [2] "The JSON.parse() static method parses a JSON string, constructing the JavaScript value or object described by the string."
// @retrieved   2026-12-05
// @tests       tests/http.test.ts
// @requirement SDKL-HTTP-003
export async function collectBytes(body: RequestBody): Promise<Uint8Array> {
  if (body instanceof Uint8Array) return body;
  const chunks: Uint8Array[] = [];
  const iterator = iterateOnce(body);
  for (let step = await iterator.next(); step.done !== true; step = await iterator.next()) chunks.push(step.value);
  const result = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  chunks.reduce((offset, chunk) => {
    result.set(chunk, offset);
    return offset + chunk.length;
  }, 0);
  return result;
}

const LONG_DIGITS = /\d{16}/;
const UNSAFE_INTEGER = /^-?[1-9]\d{15,}$/;
const NUMBER_TOKEN = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

/** The JSON text with every integer outside Number's safe range written as a string "<mark><digits>". */
function markUnsafeIntegers(text: string, mark: string): string {
  let marked = "";
  let copied = 0;
  let at = 0;
  while (at < text.length) {
    const code = text.charCodeAt(at);
    if (code === 0x22) {
      // A string: skip to its closing quote, past escapes.
      at += 1;
      while (at < text.length && text.charCodeAt(at) !== 0x22) at += text.charCodeAt(at) === 0x5c ? 2 : 1;
      at += 1;
    } else if (code === 0x2d || (code >= 0x30 && code <= 0x39)) {
      NUMBER_TOKEN.lastIndex = at;
      const token = NUMBER_TOKEN.exec(text)?.[0] ?? text[at] ?? "";
      if (UNSAFE_INTEGER.test(token) && !Number.isSafeInteger(Number(token))) {
        marked += `${text.slice(copied, at)}"${mark}${token}"`;
        copied = at + token.length;
      }
      at += token.length;
    } else {
      at += 1;
    }
  }
  return marked + text.slice(copied);
}

/**
 * JSON.parse that keeps every digit of an integer outside the safe range (beyond +-2^53): such a value comes back as a
 * bigint instead of a rounded number. Every other value is what JSON.parse returns, so safe integers stay numbers.
 */
export function parseJson(text: string): unknown {
  if (!LONG_DIGITS.test(text)) return JSON.parse(text) as unknown;
  const mark = `sdkloom-int-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}:`;
  return JSON.parse(markUnsafeIntegers(text, mark), (_key: string, value: unknown) => (typeof value === "string" && value.startsWith(mark) ? BigInt(value.slice(mark.length)) : value)) as unknown;
}

export class HttpResponse {
  readonly status: number;
  readonly headers: HeaderList;
  readonly #body: RequestBody;
  #bytes: Promise<Uint8Array> | undefined;

  constructor(status: number, headers: HeaderList, body: RequestBody) {
    this.status = status;
    this.headers = headers;
    this.#body = body;
  }

  header(name: string): string | undefined {
    return findHeader(this.headers, name);
  }

  /** What console.log, JSON.stringify and String() show: the status and the headers without credentials. */
  toJSON(): { readonly status: number; readonly headers: HeaderList } {
    return { status: this.status, headers: redactHeaders(this.headers) };
  }

  toString(): string {
    return `HttpResponse ${JSON.stringify(this.toJSON())}`;
  }

  [INSPECT](): unknown {
    return { class: "HttpResponse", ...this.toJSON() };
  }

  bytes(): Promise<Uint8Array> {
    this.#bytes ??= collectBytes(this.#body);
    return this.#bytes;
  }

  /** The body as it arrives, for a streamed response; a buffered body comes as one chunk. Read it once. */
  async *chunks(): AsyncGenerator<Uint8Array, void, undefined> {
    if (this.#body instanceof Uint8Array || this.#bytes !== undefined) {
      yield await this.bytes();
      return;
    }
    yield* this.#body;
  }

  async text(): Promise<string> {
    return new TextDecoder().decode(await this.bytes());
  }

  async json(): Promise<unknown> {
    const text = await this.text();
    return text === "" ? undefined : parseJson(text);
  }
}
// @end

// @block       http.url
// @summary     Builds a request URL: percent-encodes path parameters and appends query parameters in order. A path parameter of "." or ".." is refused with an ArgumentError: URL parsers read it as a step up the path, even percent-encoded. A {+name} placeholder (RFC 6570 reserved expansion, limited to "/") takes a value that spans segments, each encoded on its own.
// @versions    >=18
// @source      [1] https://www.rfc-editor.org/rfc/rfc3986#section-2.1
// @quote       [1] "A percent-encoding mechanism is used to represent a data octet in a component when that octet's corresponding character is outside the allowed set or is being used as a delimiter of, or within, the component."
// @source      [2] https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/encodeURIComponent
// @quote       [2] "Compared to encodeURI(), this function encodes more characters, including those that are part of the URI syntax."
// @source      [3] https://developer.mozilla.org/en-US/docs/Web/API/URLSearchParams
// @quote       [3] "The URLSearchParams interface defines utility methods to work with the query string of a URL."
// @source      [4] https://www.rfc-editor.org/rfc/rfc3986#section-3.3
// @quote       [4] "also known as dot-segments, are defined for relative reference within the path name hierarchy."
// @source      [5] https://www.rfc-editor.org/rfc/rfc6570#section-3.2.3
// @quote       [5] "is identical to simple string expansion except that the substituted values may also contain pct-encoded triplets and characters in the reserved set."
// @retrieved   2026-12-05
// @tests       tests/http.test.ts
// @requirement SDKL-HTTP-002
export type QueryScalar = string | number | bigint | boolean;
export type QueryValue = QueryScalar | readonly QueryScalar[] | undefined;

const PLACEHOLDER = /\{([^{}]+)\}/g;

/** A call argument the SDK cannot send, found before any request is made. */
export class ArgumentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArgumentError";
  }
}

/**
 * A path parameter as one encoded segment. "." and ".." are refused: URL parsers treat them, even percent-encoded, as
 * steps up the path, so the request would reach another resource.
 */
export function pathSegment(name: string, value: QueryScalar): string {
  const text = String(value);
  if (text === "." || text === "..") throw new ArgumentError(`path parameter ${name} cannot be "${text}": a URL would read it as a step up the path`);
  return encodeURIComponent(text);
}

export function buildUrl(
  base: string,
  template: string,
  pathParams: Readonly<Record<string, QueryScalar>>,
  query: readonly (readonly [string, QueryValue])[],
): string {
  const path = template.replace(PLACEHOLDER, (_match: string, placeholder: string) => {
    // {+name} (RFC 6570 reserved expansion, limited to "/"): the value may span segments, each encoded on its own.
    const reserved = placeholder.startsWith("+");
    const name = reserved ? placeholder.slice(1) : placeholder;
    const value = pathParams[name];
    if (value === undefined) throw new ArgumentError(`missing path parameter ${name}`);
    return reserved ? String(value).split("/").map((segment) => pathSegment(name, segment)).join("/") : pathSegment(name, value);
  });
  const search = new URLSearchParams();
  for (const [name, value] of query) {
    if (value === undefined) continue;
    const items: readonly QueryScalar[] = typeof value === "object" ? value : [value];
    items.forEach((item) => search.append(name, String(item)));
  }
  const queryString = search.toString();
  return `${base.replace(/\/+$/, "")}${path}${queryString === "" ? "" : `?${queryString}`}`;
}
// @end
