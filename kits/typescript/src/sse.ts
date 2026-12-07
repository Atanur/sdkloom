// sdkloom TypeScript kit: reading a stream of server-sent events.

import { parseJson } from "./http.ts";
import { DecodeError, encodeJson, type Decoder } from "./models.ts";

// @block       sse.parse
// @summary     Reads a text/event-stream response as it arrives: splits lines on CRLF, LF or CR (also across chunks), collects event, data and id fields, dispatches on a blank line, drops an unfinished event at the end, and decodes each event's data (JSON for a typed stream, text for a string stream).
// @versions    >=18
// @source      [1] https://html.spec.whatwg.org/multipage/server-sent-events.html
// @quote       [1] "Event streams in this format must always be encoded as UTF-8."
// @quote       [1] "Once the end of the file is reached, any pending data must be discarded."
// @quote       [1] "If value starts with a U+0020 SPACE"
// @retrieved   2026-12-06
// @tests       tests/sse.test.ts
// @requirement SDKL-SSE-001

/** One server-sent event: its type ("message" unless the server named one), the last event ID and its data. */
export interface ServerSentEvent<T> {
  readonly event: string;
  readonly id: string;
  readonly data: T;
}

/** Parses the WHATWG event-stream format; yields each event as soon as its blank line arrives. */
export async function* parseEvents(chunks: AsyncIterable<Uint8Array>): AsyncGenerator<ServerSentEvent<string>, void, undefined> {
  // TextDecoder drops one leading byte order mark and keeps multi-byte characters split across chunks whole.
  const decoder = new TextDecoder();
  let buffer = "";
  let type = "";
  let data = "";
  let lastId = "";
  const line = (text: string): ServerSentEvent<string> | undefined => {
    if (text === "") {
      if (data === "") {
        type = "";
        return undefined;
      }
      const event = { event: type === "" ? "message" : type, id: lastId, data: data.endsWith("\n") ? data.slice(0, -1) : data };
      type = "";
      data = "";
      return event;
    }
    if (text.startsWith(":")) return undefined;
    const colon = text.indexOf(":");
    const field = colon === -1 ? text : text.slice(0, colon);
    const raw = colon === -1 ? "" : text.slice(colon + 1);
    const value = raw.startsWith(" ") ? raw.slice(1) : raw;
    if (field === "event") type = value;
    else if (field === "data") data += `${value}\n`;
    else if (field === "id" && !value.includes("\0")) lastId = value;
    return undefined;
  };
  const drain = function* (final: boolean): Generator<ServerSentEvent<string>> {
    for (;;) {
      const end = buffer.search(/[\r\n]/);
      if (end === -1) return;
      // A CR at the end of what has arrived may be the first half of a CRLF.
      if (buffer[end] === "\r" && end === buffer.length - 1 && !final) return;
      const next = buffer[end] === "\r" && buffer[end + 1] === "\n" ? end + 2 : end + 1;
      const event = line(buffer.slice(0, end));
      buffer = buffer.slice(next);
      if (event !== undefined) yield event;
    }
  };
  for await (const chunk of chunks) {
    buffer += decoder.decode(chunk, { stream: true });
    yield* drain(false);
  }
  buffer += decoder.decode();
  yield* drain(true);
}

/** Events whose data is read with the decoder after parseJson (JSON.parse that keeps 64-bit integers exact), or kept as text when there is no decoder. */
export async function* decodeEvents<T>(events: AsyncIterable<ServerSentEvent<string>>, decode: Decoder<T> | undefined): AsyncGenerator<ServerSentEvent<T>, void, undefined> {
  for await (const event of events) {
    if (decode === undefined) {
      yield event as ServerSentEvent<unknown> as ServerSentEvent<T>;
      continue;
    }
    let value: unknown;
    try {
      value = parseJson(event.data);
    } catch (error: unknown) {
      throw new DecodeError("$", `the event data is not JSON: ${error instanceof Error ? error.message : String(error)}`);
    }
    yield { event: event.event, id: event.id, data: decode(value, "$") };
  }
}
/** Writes events in the event-stream format (mocks and tests); data that is not a string is written as JSON. */
export function encodeEvents(events: readonly ServerSentEvent<unknown>[]): string {
  return events
    .map((event) => {
      const data = typeof event.data === "string" ? event.data : new TextDecoder().decode(encodeJson(event.data));
      const lines = [
        ...(event.event === "message" ? [] : [`event: ${event.event}`]),
        ...(event.id === "" ? [] : [`id: ${event.id}`]),
        ...data.split(/\r\n|\r|\n/).map((line) => `data: ${line}`),
      ];
      return `${lines.join("\n")}\n\n`;
    })
    .join("");
}
// @end
