// Runs sdkloom scenarios and schema round-trips against the generated TypeScript SDK compiled to JavaScript, on any
// Node.js version the SDK supports (18+). Plain JavaScript on purpose: older Node versions cannot strip types.
//
// Reads a plan as JSON on stdin and prints one observation per case as JSON on stdout.

import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { join } from "node:path";

const read = async () => {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
};

// The plan holds 64-bit integers that a double would round, so it is read with the SDK's own parseJson (which keeps
// them as bigint); where the SDK is comes from the plan, hence the plain parse first.
const planText = await read();
const location = JSON.parse(planText).sdk;
const sdk = await import(pathToFileURL(join(location, "index.js")).href);
const models = await import(pathToFileURL(join(location, "models.js")).href);
const { encodeJson } = await import(pathToFileURL(join(location, "runtime", "models.js")).href);
const { parseJson } = await import(pathToFileURL(join(location, "runtime", "http.js")).href);
const plan = parseJson(planText);

/** JSON text where a bigint is a JSON number with all its digits (JSON.stringify throws on it). `replacer` runs first. */
const dump = (value, replacer = (_key, item) => item) => {
  const mark = `harness-int-${Math.random().toString(36).slice(2)}:`;
  const text = JSON.stringify(value, (key, item) => {
    const replaced = replacer(key, item);
    return typeof replaced === "bigint" ? `${mark}${replaced}` : replaced;
  });
  return text.replace(new RegExp(`"${mark}(-?\\d+)"`, "g"), "$1");
};

/**
 * A value of this type as the JSON it is sent as: models with fields sent under other names have an encode<Name>.
 * Scenarios and schema samples are written in JSON, so `fromWire` is its inverse for the values a case passes in.
 */
const toWire = (value, node) => {
  if (node === undefined || value === undefined || value === null) return value;
  if (node.kind === "ref") return typeof models[`encode${node.name}`] === "function" ? models[`encode${node.name}`](value) : value;
  if (node.kind === "list") return value.map((item) => toWire(item, node.item));
  if (node.kind === "map") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, toWire(item, node.value)]));
  return value;
};

const fromWire = (value, node) => {
  if (node === undefined || value === undefined || value === null) return value;
  if (node.kind === "ref") return typeof models[`decode${node.name}`] === "function" ? models[`decode${node.name}`](value) : value;
  if (node.kind === "list") return value.map((item) => fromWire(item, node.item));
  if (node.kind === "map") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fromWire(item, node.value)]));
  return value;
};

const wire = (value, node) => {
  if (value === undefined || value === null) return null;
  if (value instanceof Uint8Array) return new TextDecoder().decode(value);
  return parseJson(new TextDecoder().decode(encodeJson(toWire(value, node))));
};

/**
 * A value as the SDK hands it to its user, as JSON: models keep their SDK field names (`replyTo`, not `reply_to`),
 * which is what a scenario's `expect.decoded` is written in. Bytes are text, as in `wire`; unset fields are left out.
 */
const decoded = (value) => {
  if (value === undefined || value === null) return null;
  if (value instanceof Uint8Array) return new TextDecoder().decode(value);
  return parseJson(dump(value, (_key, item) => (item instanceof Uint8Array ? new TextDecoder().decode(item) : item)));
};

const failure = (error) => (error instanceof Error ? { ok: false, error: error.name, message: error.message } : { ok: false, error: String(error), message: "" });

/** The answers in order; the last one repeats. */
const answerFor = (answers, index) => answers[Math.min(index, answers.length - 1)];

/** A webhook case: verify and read the body with the SDK's verify<Name>Webhook. */
function webhook(item) {
  const hook = item.webhook;
  const verify = sdk[hook.verify];
  if (typeof verify !== "function") return { id: item.id, outcome: { ok: false, error: "UnknownWebhook", message: hook.verify } };
  try {
    const payload = verify(new TextEncoder().encode(hook.body), hook.headers, hook.secret, { nowSeconds: hook.now });
    return { id: item.id, outcome: { ok: true, value: wire(payload, hook.payloadType) }, decoded: decoded(payload) };
  } catch (error) {
    return { id: item.id, outcome: failure(error) };
  }
}

/** A logic case: call the SDK's logic function with its inputs. */
function logic(item) {
  const fn = sdk[item.logic.name];
  if (typeof fn !== "function") return { id: item.id, outcome: { ok: false, error: "UnknownLogic", message: item.logic.name } };
  try {
    const value = fn(item.logic.args);
    return { id: item.id, outcome: { ok: true, value: wire(value) }, decoded: decoded(value) };
  } catch (error) {
    // Any failure is reported as Error, as in every language.
    return { id: item.id, outcome: { ok: false, error: "Error", message: error instanceof Error ? error.message : String(error) } };
  }
}

async function scenario(item) {
  if (item.webhook !== undefined) return webhook(item);
  if (item.logic !== undefined) return logic(item);
  const requests = [];
  const server = createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const answer = answerFor(item.answers, requests.length);
      requests.push({ method: request.method, url: request.url, headers: request.headers, body: Buffer.concat(chunks).toString("utf8") });
      const json = answer.json;
      const body = Buffer.from(answer.text ?? (json === undefined ? "" : dump(json)), "utf8");
      const headers = { ...(json === undefined ? {} : { "content-type": "application/json" }), ...(answer.headers ?? {}) };
      const reply = () => {
        if (answer.truncate) {
          // A Content-Length longer than the body, then the connection closes: the body ends early.
          response.writeHead(answer.status, { ...headers, "content-length": String(body.length + 16) });
          response.write(body);
          setTimeout(() => request.socket.destroy(), 10);
        } else if (answer.chunked) {
          // Without a Content-Length, node sends the body with chunked transfer coding, here in two chunks.
          response.writeHead(answer.status, headers);
          response.write(body.subarray(0, Math.floor(body.length / 2)));
          response.end(body.subarray(Math.floor(body.length / 2)));
        } else {
          response.writeHead(answer.status, headers);
          response.end(body);
        }
      };
      if (answer.delayMs === undefined) reply();
      else setTimeout(reply, answer.delayMs);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const Client = sdk[plan.client];
    const client = new Client({ ...(item.config ?? {}), baseUrl: `http://127.0.0.1:${server.address().port}`, timeoutMs: item.config?.timeoutMs ?? 5000 });
    let outcome;
    // The result as the SDK's user sees it (SDK field names); absent when the call failed.
    let seen;
    // A multipart body is described in the scenario as parts; files are sent as UTF-8 bytes.
    if (item.bodyType !== undefined && item.args?.body !== undefined) item = { ...item, args: { ...item.args, body: fromWire(item.args.body, item.bodyType) } };
    if (item.multipart && item.args?.body !== undefined) {
      const parts = item.args.body.parts.map((part) => ({ ...part, value: part.filename === undefined ? part.value : new TextEncoder().encode(part.value) }));
      item = { ...item, args: { ...item.args, body: new sdk.MultipartForm(parts) } };
    }
    // all: the operation's iterator over every page, e.g. listPaymentsAll.
    const method = item.all ? `${item.op}All` : item.wait ? `${item.op}AndWait` : item.op;
    if (typeof client[method] !== "function") return { id: item.id, outcome: { ok: false, error: "UnknownOperation", message: method } };
    try {
      if (item.events) {
        // Server-sent events: every event the stream delivers, with its data as JSON.
        const events = [];
        const seenEvents = [];
        for await (const event of item.hasArgs ? client[method](item.args) : client[method]()) {
          events.push({ event: event.event, id: event.id, data: wire(event.data, item.resultType) });
          seenEvents.push({ event: event.event, id: event.id, data: decoded(event.data) });
        }
        outcome = { ok: true, value: events };
        seen = { value: seenEvents };
      } else if (item.all) {
        const items = [];
        const seenItems = [];
        for await (const entry of item.hasArgs ? client[method](item.args) : client[method]()) {
          items.push(wire(entry, item.resultType));
          seenItems.push(decoded(entry));
        }
        outcome = { ok: true, value: items };
        seen = { value: seenItems };
      } else {
        const value = item.hasArgs ? await client[method](item.args) : await client[method]();
        outcome = { ok: true, value: wire(value, item.resultType) };
        seen = { value: decoded(value) };
      }
    } catch (error) {
      outcome = failure(error);
    }
    return { id: item.id, outcome, ...(seen === undefined ? {} : { decoded: seen.value }), ...(requests.length === 0 ? {} : { received: requests[0], requests }) };
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
}

function roundTrip(item) {
  const decode = models[`decode${item.type}`];
  if (decode === undefined) return { id: item.id, outcome: { ok: false, error: "MissingDecoder", message: `decode${item.type}` } };
  try {
    return { id: item.id, outcome: { ok: true, value: wire(decode(item.value), { kind: "ref", name: item.type }) } };
  } catch (error) {
    return { id: item.id, outcome: failure(error) };
  }
}

const results = [];
for (const item of plan.cases) results.push(plan.mode === "roundtrip" ? roundTrip(item) : await scenario(item));
process.stdout.write(dump(results));
