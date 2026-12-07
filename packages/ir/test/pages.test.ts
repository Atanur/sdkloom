import { test } from "node:test";
import assert from "node:assert/strict";
import type { Ir, Operation, Pagination, Param, Wait } from "../src/ir.ts";
import { bodyCursorModels, bodyCursorPath, needsWire, retainedPollParams, wireName, wireTypes } from "../src/pages.ts";

const STRING = { kind: "primitive", name: "string" } as const;
const field = (name: string, type: Ir["types"][number]["type"], wire?: string) => ({ name, type, optional: false, nullable: false, ...(wire === undefined ? {} : { wire }) });

test("wireName is the wire name or the field's own name", () => {
  assert.equal(wireName({ name: "replyTo", wire: "reply_to" }), "reply_to");
  assert.equal(wireName({ name: "to" }), "to");
});

test("wireTypes finds the models with renamed fields and every model that holds one", () => {
  const ir = {
    types: [
      { name: "Mail", type: { kind: "object", fields: [field("replyTo", STRING, "reply_to")] } },
      { name: "Outbox", type: { kind: "object", fields: [field("mails", { kind: "list", item: { kind: "ref", name: "Mail" } })] } },
      { name: "Choice", type: { kind: "union", discriminator: "type", variants: [{ tag: "mail", type: "Mail" }] } },
      { name: "Plain", type: { kind: "object", fields: [field("id", STRING)] } },
    ],
  } as unknown as Ir;
  const wired = wireTypes(ir);

  assert.deepEqual([...wired].sort(), ["Choice", "Mail", "Outbox"]);
  assert.equal(needsWire({ kind: "map", value: { kind: "ref", name: "Outbox" } }, wired), true);
  assert.equal(needsWire({ kind: "ref", name: "Plain" }, wired), false);
});

test("bodyCursorPath splits a body cursor into field names and is undefined for a query cursor", () => {
  const cursor: Pagination = { kind: "cursor", items: "data", next: "next", param: "variables.after", in: "body" };
  assert.deepEqual(bodyCursorPath(cursor), ["variables", "after"]);
  assert.deepEqual(bodyCursorPath({ ...cursor, param: "after" }), ["after"]);
  assert.equal(bodyCursorPath({ kind: "cursor", items: "data", next: "next", param: "cursor" }), undefined);
  assert.equal(bodyCursorPath({ kind: "offset", items: "data", param: "offset" }), undefined);
});

test("bodyCursorModels names the model each path segment is a field of", () => {
  const ir = {
    types: [
      { name: "Request", type: { kind: "object", fields: [field("query", STRING), field("variables", { kind: "ref", name: "Variables" })] } },
      { name: "Variables", type: { kind: "object", fields: [field("after", STRING)] } },
    ],
  } as unknown as Ir;
  const operation = { name: "search", body: { kind: "ref", name: "Request" } } as unknown as Operation;

  assert.deepEqual(bodyCursorModels(ir, operation, ["variables", "after"]), ["Request", "Variables"]);
  assert.deepEqual(bodyCursorModels(ir, operation, ["query"]), ["Request"]);
  assert.throws(() => bodyCursorModels(ir, operation, ["query", "after"]), /no model at after/);
});

const param = (name: string, location: Param["in"], kind: "string" | "int" = "string", optional = false): Param => ({ name, in: location, type: { kind: "primitive", name: kind }, optional });
const run = (params: Param[]): Operation => ({ name: "op", method: "GET", path: "/", params, errors: [], stability: "stable", use: [] }) as Operation;
const wait = { poll: "getRun", param: "runId", from: "id", field: "status", done: ["done"], intervalMs: 1, timeoutMs: 2 } satisfies Wait;

test("retainedPollParams keeps the poll parameters the starting operation also has, except the id", () => {
  const start = run([param("owner", "path"), param("repo", "path"), param("ref", "query", "string", true), param("only", "query")]);
  const poll = run([param("owner", "path"), param("repo", "path"), param("runId", "path", "int"), param("ref", "query", "string", true)]);

  assert.deepEqual(retainedPollParams(start, poll, wait).map((entry) => entry.name), ["owner", "repo", "ref"]);
});

test("retainedPollParams ignores a parameter whose location, type or presence differs", () => {
  const start = run([param("owner", "query"), param("repo", "path", "int"), param("ref", "query", "string", true), param("runId", "path", "int")]);
  const poll = run([param("owner", "path"), param("repo", "path"), param("runId", "path", "int"), param("ref", "query")]);

  assert.deepEqual(retainedPollParams(start, poll, wait), []);
});
