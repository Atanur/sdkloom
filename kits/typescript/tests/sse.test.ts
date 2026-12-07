// @requirement SDKL-SSE-001
import { test } from "node:test";
import assert from "node:assert/strict";
import { asInt64, asObject, DecodeError } from "../src/models.ts";
import { decodeEvents, encodeEvents, parseEvents, type ServerSentEvent } from "../src/sse.ts";

async function* chunksOf(...parts: string[]): AsyncGenerator<Uint8Array> {
  for (const part of parts) yield new TextEncoder().encode(part);
}

async function all<T>(events: AsyncIterable<T>): Promise<T[]> {
  const found: T[] = [];
  for await (const event of events) found.push(event);
  return found;
}

test("parses events with types, multi-line data, ids that carry over, comments and every line ending", async () => {
  const stream = "\uFEFF: comment\r\nevent: created\r\ndata: {\"a\":1}\r\nid: 7\r\n\r\ndata:first\ndata: second\n\nretry: 10\rdata:  spaced\r\r";

  assert.deepEqual(await all(parseEvents(chunksOf(stream))), [
    { event: "created", id: "7", data: '{"a":1}' },
    { event: "message", id: "7", data: "first\nsecond" },
    { event: "message", id: "7", data: " spaced" },
  ]);
});

test("lines and characters split across chunks, a CR then LF in the next chunk, and an unfinished event at the end", async () => {
  const euro = new TextEncoder().encode("data: €\r\n\r\n");
  async function* split(): AsyncGenerator<Uint8Array> {
    yield euro.slice(0, 7);
    yield euro.slice(7, 10);
    yield euro.slice(10);
    yield new TextEncoder().encode("data: dropped\n");
  }

  assert.deepEqual(await all(parseEvents(split())), [{ event: "message", id: "", data: "€" }]);
});

test("an event with no data is not dispatched, and a field without a colon has an empty value", async () => {
  assert.deepEqual(await all(parseEvents(chunksOf("event: ping\n\ndata\n\nid\ndata: x\n\n"))), [
    { event: "message", id: "", data: "" },
    { event: "message", id: "", data: "x" },
  ]);
});

test("yields an event as soon as its blank line arrives, before the stream ends", async () => {
  let ended = false;
  async function* slow(): AsyncGenerator<Uint8Array> {
    yield new TextEncoder().encode("data: one\n\n");
    await new Promise<void>((resolve) => setTimeout(() => resolve(), 20));
    ended = true;
    yield new TextEncoder().encode("data: two\n\n");
  }
  const events = parseEvents(slow());

  assert.equal((await events.next()).value?.data, "one");
  assert.equal(ended, false);
  assert.equal((await events.next()).value?.data, "two");
});

test("decodes JSON data with the decoder, keeps text without one, and fails on data that is not JSON", async () => {
  const typed = decodeEvents(parseEvents(chunksOf('data: {"n": 2}\n\n')), (value) => (value as { n: number }).n * 10);
  const text = decodeEvents(parseEvents(chunksOf("data: plain\n\n")), undefined);
  const broken = decodeEvents(parseEvents(chunksOf("data: {nope\n\n")), (value) => value);

  assert.deepEqual(await all(typed), [{ event: "message", id: "", data: 20 }]);
  assert.deepEqual(await all(text), [{ event: "message", id: "", data: "plain" } satisfies ServerSentEvent<string>]);
  await assert.rejects(all(broken), (error: unknown) => error instanceof DecodeError && error.message.startsWith("$: the event data is not JSON"));
});

test("encodeEvents writes what parseEvents reads back", async () => {
  const events = [
    { event: "created", id: "1", data: { amount: "10.00", note: "two\nlines" } },
    { event: "message", id: "", data: "first line\nsecond line" },
  ];
  const parsed = await all(parseEvents(chunksOf(encodeEvents(events))));

  assert.deepEqual(parsed, [
    { event: "created", id: "1", data: '{"amount":"10.00","note":"two\\nlines"}' },
    { event: "message", id: "1", data: "first line\nsecond line" },
  ]);
});

test("decodeEvents keeps a 64-bit integer in the event data exact", async () => {
  const events = (async function* (): AsyncGenerator<ServerSentEvent<string>> {
    yield { event: "message", id: "", data: '{"id":9223372036854775807}' };
  })();
  const decoded = await all(decodeEvents(events, (value, path) => asInt64(asObject(value, path)["id"], `${path}.id`)));

  assert.deepEqual(decoded.map((event) => event.data), [9223372036854775807n]);
});
