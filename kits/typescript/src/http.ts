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

// @block       http.response
// @summary     A received HTTP response whose body can be read as bytes, text or JSON any number of times, or chunk by chunk as it arrives when the transport streamed it.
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
  for await (const chunk of body) chunks.push(chunk);
  const result = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  chunks.reduce((offset, chunk) => {
    result.set(chunk, offset);
    return offset + chunk.length;
  }, 0);
  return result;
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
    return text === "" ? undefined : (JSON.parse(text) as unknown);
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
export type QueryScalar = string | number | boolean;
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
