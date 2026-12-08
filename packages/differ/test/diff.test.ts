import { test } from "node:test";
import assert from "node:assert/strict";
import { del, extract, get, head, hmacSignature, middleware, model, options as optionsOp, part, post, sdk, t, union, webhook, type MiddlewareDef, type SdkOptions } from "@sdkloom/core";
import type { Ir } from "@sdkloom/ir";
import { bumpOf, diffApi, nextVersion, type Change } from "../src/index.ts";

const Card = model("Card", { last4: t.string() });
const Bank = model("Bank", { iban: t.string() });
const Method = union("Method", "type", { card: Card, bank: Bank });
const Pet = model("Pet", { id: t.string(), name: t.string(), tag: t.optional(t.string()), status: t.enum(["available", "sold"]), method: Method });
const NewPet = model("NewPet", { name: t.string(), tag: t.optional(t.string()) });
const bearer = middleware("bearer", { config: { apiKey: t.secret() } }, async (req, next) => next(req));

const BASE: SdkOptions = {
  servers: { production: "https://api.example.com" },
  use: [bearer],
  operations: {
    getPet: get("/pets/{id}", { path: { id: t.string() }, query: { expand: t.optional(t.string()) }, returns: Pet, errors: { 404: "NotFound" } }),
    createPet: post("/pets", { body: NewPet, returns: Pet }),
    deletePet: del("/pets/{id}", { path: { id: t.string() } }),
    getOwnerPet: get("/owners/{owner}/pets/{pet}", { path: { owner: t.string(), pet: t.string() }, returns: Pet }),
  },
};

const ir = (options: SdkOptions = BASE): Ir => extract(sdk("Petstore", options)).ir;

function changes(next: Ir): readonly Change[] {
  return diffApi(ir(), next);
}

function only(next: Ir): Change {
  const found = changes(next);
  assert.equal(found.length, 1, JSON.stringify(found, null, 2));
  return found[0] as Change;
}

const operations = BASE.operations;
const withPet = (fields: Parameters<typeof model>[1]): SdkOptions => {
  const changed = model("Pet", fields);
  return {
    ...BASE,
    operations: {
      ...operations,
      getPet: get("/pets/{id}", { path: { id: t.string() }, query: { expand: t.optional(t.string()) }, returns: changed, errors: { 404: "NotFound" } }),
      createPet: post("/pets", { body: NewPet, returns: changed }),
      getOwnerPet: get("/owners/{owner}/pets/{pet}", { path: { owner: t.string(), pet: t.string() }, returns: changed }),
    },
  };
};

test("identical surfaces have no changes and a patch bump", () => {
  assert.deepEqual(changes(ir()), []);
  assert.equal(bumpOf([]), "patch");
});

test("removing a response field is major; adding an optional one is minor", () => {
  const removed = only(ir(withPet({ id: t.string(), tag: t.optional(t.string()), status: t.enum(["available", "sold"]), method: Method })));
  const added = only(ir(withPet({ id: t.string(), name: t.string(), tag: t.optional(t.string()), status: t.enum(["available", "sold"]), method: Method, age: t.optional(t.int()) })));

  assert.equal(removed.rule, "FIELD-REMOVED");
  assert.equal(removed.path, "types.Pet.name");
  assert.deepEqual(removed.bump, { typescript: "major", python: "major", java: "major", go: "major", rust: "major", csharp: "major" });
  assert.equal(added.rule, "FIELD-ADDED");
  assert.deepEqual(added.bump, { typescript: "minor", python: "minor", java: "minor", go: "minor", rust: "minor", csharp: "minor" });
});

test("an optional field added to a request model is major in Rust only: struct literals name every field", () => {
  const request = model("NewPet", { name: t.string(), tag: t.optional(t.string()), age: t.optional(t.int()) });
  const added = only(ir({ ...BASE, operations: { ...operations, createPet: post("/pets", { body: request, returns: Pet }) } }));

  assert.equal(added.rule, "FIELD-ADDED");
  assert.deepEqual(added.bump, { typescript: "minor", python: "minor", java: "minor", go: "minor", rust: "major", csharp: "minor" });
});

test("an operation's first query parameter adds a params argument in Go, Rust and C#, so it is major there; a later one only in Rust", () => {
  const first = only(ir({ ...BASE, operations: { ...operations, deletePet: del("/pets/{id}", { path: { id: t.string() }, query: { hard: t.optional(t.bool()) } }) } }));
  const second = only(ir({ ...BASE, operations: { ...operations, getPet: get("/pets/{id}", { path: { id: t.string() }, query: { expand: t.optional(t.string()), fields: t.optional(t.string()) }, returns: Pet, errors: { 404: "NotFound" } }) } }));

  assert.deepEqual([first.rule, first.bump.go, first.bump.rust, first.bump.csharp, first.bump.java, first.bump.typescript], ["PARAM-ADDED", "major", "major", "major", "minor", "minor"]);
  assert.deepEqual([second.rule, second.bump.go, second.bump.rust, second.bump.csharp], ["PARAM-ADDED", "minor", "major", "minor"]);
});

test("a required field in a request model is major, in a response-only model minor", () => {
  const request = model("NewPet", { name: t.string(), tag: t.optional(t.string()), owner: t.string() });
  const inRequest = only(ir({ ...BASE, operations: { ...operations, createPet: post("/pets", { body: request, returns: Pet }) } }));
  const inResponse = only(ir(withPet({ id: t.string(), name: t.string(), tag: t.optional(t.string()), status: t.enum(["available", "sold"]), method: Method, owner: t.string() })));

  assert.deepEqual(inRequest.bump, { typescript: "major", python: "major", java: "major", go: "major", rust: "major", csharp: "major" });
  // Python puts required fields before optional ones, so the new field moves the optional tag in positional calls.
  assert.deepEqual(inResponse.bump, { typescript: "minor", python: "major", java: "minor", go: "minor", rust: "minor", csharp: "minor" });
});

test("rules that differ by language: optionality of response fields and path parameters", () => {
  const required = changes(ir(withPet({ id: t.string(), name: t.string(), tag: t.string(), status: t.enum(["available", "sold"]), method: Method }))).find((change) => change.rule === "FIELD-REQUIRED") as Change;
  const renamed = only(ir({ ...BASE, operations: { ...operations, deletePet: del("/pets/{petId}", { path: { petId: t.string() } }) } }));
  const reordered = only(ir({ ...BASE, operations: { ...operations, getOwnerPet: get("/owners/{owner}/pets/{pet}", { path: { pet: t.string(), owner: t.string() }, returns: Pet }) } }));

  assert.equal(required.rule, "FIELD-REQUIRED");
  // Go's field changes from sdkruntime.Opt[T] to T.
  assert.deepEqual(required.bump, { typescript: "minor", python: "minor", java: "major", go: "major", rust: "major", csharp: "major" });
  assert.equal(renamed.rule, "PATH-PARAM-RENAMED");
  assert.deepEqual(renamed.bump, { typescript: "major", python: "major", java: "patch", go: "patch", rust: "patch", csharp: "major" });
  assert.equal(reordered.rule, "PATH-PARAMS-REORDERED");
  assert.deepEqual(reordered.bump, { typescript: "patch", python: "major", java: "major", go: "major", rust: "major", csharp: "major" });
});

test("operations, parameters, errors, enums, unions, servers and config", () => {
  const rules = (options: SdkOptions): string[] => changes(ir(options)).map((change) => `${change.rule} ${change.path}`);
  const { deletePet: _removed, ...rest } = operations;

  assert.deepEqual(rules({ ...BASE, operations: rest }), ["OPERATION-REMOVED operations.deletePet"]);
  assert.deepEqual(rules({ ...BASE, operations: { ...operations, listPets: get("/pets", { returns: t.list(Pet) }) } }), ["OPERATION-ADDED operations.listPets"]);
  assert.deepEqual(rules({ ...BASE, operations: { ...operations, deletePet: del("/pets/{id}", { path: { id: t.string() }, deprecated: "Gone soon." }) } }), ["OPERATION-DEPRECATED operations.deletePet"]);
  assert.deepEqual(rules({ ...BASE, operations: { ...operations, getPet: get("/pets/{id}", { path: { id: t.string() }, query: { expand: t.string() }, returns: Pet, errors: { 404: "NotFound" } }) } }), [
    "PARAM-REQUIRED operations.getPet.params.expand",
  ]);
  assert.deepEqual(rules({ ...BASE, operations: { ...operations, getPet: get("/pets/{id}", { path: { id: t.string() }, query: { expand: t.optional(t.string()) }, returns: Pet, errors: { 404: "NotFound", 410: "Gone" } }) } }), [
    "ERROR-ADDED operations.getPet.errors.410",
  ]);
  assert.deepEqual(rules({ ...BASE, operations: { ...operations, deletePet: del("/pets/{id}", { path: { id: t.string() }, returns: Pet }) } }), ["RETURNS-ADDED operations.deletePet.returns"]);
  assert.deepEqual(rules(withPet({ id: t.string(), name: t.string(), tag: t.optional(t.string()), status: t.enum(["available", "sold", "pending"]), method: Method })), ["ENUM-VALUE-ADDED types.Pet.status"]);
  assert.deepEqual(rules({ ...BASE, servers: { production: "https://api.example.com", sandbox: "https://sandbox.example.com" } }), ["SERVER-ADDED servers.sandbox"]);
  const strict = middleware("bearer", { config: { apiKey: t.secret(), tenant: t.string() } }, async (req, next) => next(req));
  assert.deepEqual(rules({ ...BASE, use: [strict] }), ["CONFIG-ADDED middlewares.bearer.config.tenant"]);
});

test("the bump is the largest change in any language; versions follow it", () => {
  const found = changes(ir(withPet({ id: t.string(), name: t.string(), tag: t.string(), status: t.enum(["available", "sold"]), method: Method })));

  assert.equal(bumpOf(found), "major");
  assert.equal(bumpOf(found, "typescript"), "minor");
  assert.equal(bumpOf(found, "python"), "major");
  assert.equal(nextVersion("1.4.2", "major"), "2.0.0");
  assert.equal(nextVersion("1.4.2", "minor"), "1.5.0");
  assert.equal(nextVersion("1.4.2", "patch"), "1.4.3");
  assert.equal(nextVersion("0.3.1", "major"), "0.4.0");
  assert.equal(nextVersion("0.3.1", "minor"), "0.3.2");
  assert.throws(() => nextVersion("one", "minor"), /version "one" is not x\.y\.z/);
});

test("documentation is not part of the API", () => {
  const documented = withPet({ id: t.string({ doc: "The id." }), name: t.string({ doc: "Shown to people." }), tag: t.optional(t.string()), status: t.enum(["available", "sold"]), method: Method });
  assert.deepEqual(changes(ir({ ...documented, doc: "Pets." })), []);
});

test("raising a language's minimum version is major in that language only", async () => {
  const { diffSupport } = await import("../src/index.ts");
  const found = diffSupport({ python: ">=3.8", java: ">=11", typescript: ">=18" }, { python: ">=3.9", java: ">=8", typescript: ">=18" });

  assert.deepEqual(found.map((change) => [change.rule, change.path, change.bump.python, change.bump.java]), [
    ["SUPPORT-NARROWED", "support.python", "major", "patch"],
    ["SUPPORT-WIDENED", "support.java", "patch", "minor"],
  ]);
});

test("Python positional construction: reordered fields and fields inserted before existing ones are major in Python", () => {
  const reordered = only(ir(withPet({ name: t.string(), id: t.string(), tag: t.optional(t.string()), status: t.enum(["available", "sold"]), method: Method })));
  const appended = only(ir(withPet({ id: t.string(), name: t.string(), tag: t.optional(t.string()), status: t.enum(["available", "sold"]), method: Method, age: t.optional(t.int()) })));
  const inserted = only(ir(withPet({ id: t.string(), name: t.string(), age: t.optional(t.int()), tag: t.optional(t.string()), status: t.enum(["available", "sold"]), method: Method })));

  assert.equal(reordered.rule, "FIELD-REORDERED");
  assert.deepEqual(reordered.bump, { typescript: "patch", python: "major", java: "patch", go: "patch", rust: "patch", csharp: "patch" });
  assert.deepEqual(appended.bump, { typescript: "minor", python: "minor", java: "minor", go: "minor", rust: "minor", csharp: "minor" });
  assert.deepEqual(inserted.bump, { typescript: "minor", python: "major", java: "minor", go: "minor", rust: "minor", csharp: "minor" });
});

test("pagination: adding the iterator is minor, removing it major, another items field major, another cursor minor", async () => {
  const { page } = await import("@sdkloom/core");
  const Page = model("PetPage", { pets: t.list(Pet), others: t.list(Pet), next: t.optional(t.string()), after: t.optional(t.string()) });
  const list = (paginate?: ReturnType<typeof page.cursor>): SdkOptions => ({
    ...BASE,
    operations: { ...operations, listPets: get("/pets", { query: { cursor: t.optional(t.string()) }, returns: Page, ...(paginate === undefined ? {} : { paginate }) }) },
  });
  const plain = ir(list());
  const paged = ir(list(page.cursor({ items: "pets", next: "next", param: "cursor" })));
  const rule = (before: Ir, after: Ir): [string, string] => {
    const found = diffApi(before, after);
    assert.equal(found.length, 1, JSON.stringify(found));
    return [found[0]?.rule ?? "", found[0]?.bump.go ?? ""];
  };

  assert.deepEqual(rule(plain, paged), ["PAGINATION-ADDED", "minor"]);
  assert.deepEqual(rule(paged, plain), ["PAGINATION-REMOVED", "major"]);
  assert.deepEqual(rule(paged, ir(list(page.cursor({ items: "pets", next: "after", param: "cursor" })))), ["PAGINATION-CHANGED", "minor"]);
  assert.deepEqual(rule(paged, ir(list(page.cursor({ items: "others", next: "next", param: "cursor" })))), ["PAGINATION-CHANGED", "major"]);
  // A cursor that moves from a query parameter into the request body is another way of fetching, not another item type.
  const Search = model("PetSearch", { text: t.string(), variables: model("PetVariables", { after: t.optional(t.string()) }) });
  const searched = ir({ ...BASE, operations: { ...operations, listPets: post("/pets/search", { body: Search, returns: Page, paginate: page.cursor({ items: "pets", next: "next", body: "variables.after" }) }) } });
  const moved = diffApi(paged, searched).filter((change) => change.rule === "PAGINATION-CHANGED");
  assert.equal(moved.length, 1);
  assert.match(moved[0]?.message ?? "", /body field variables\.after/);
  const flagged = model("PetFlagPage", { pets: t.list(Pet), more: t.bool() });
  const after = ir({ ...BASE, operations: { ...operations, listPets: get("/pets", { query: { after: t.optional(t.string()) }, returns: flagged, paginate: page.after({ items: "pets", more: "more", param: "after", id: "id" }) }) } });
  const paginationRules = (before: Ir, now: Ir): string[] => diffApi(before, now).filter((change) => change.rule.startsWith("PAGINATION")).map((change) => change.rule);
  assert.deepEqual(paginationRules(paged, after), ["PAGINATION-CHANGED"]);
  assert.deepEqual(paginationRules(plain, after), ["PAGINATION-ADDED"]);
});

test("webhooks: adding one is minor, removing it or changing its payload major, another signature minor", async () => {
  const { hmacSignature, webhook } = await import("@sdkloom/core");
  const signature = hmacSignature({ header: "x-signature", encoding: "hex", signed: "{body}", secret: "text" });
  const hooks = (payload: Parameters<typeof webhook>[0]["payload"], spec = signature): SdkOptions => ({ ...BASE, operations, webhooks: { petEvents: webhook({ payload, signature: spec }) } });
  const plain = ir({ ...BASE, operations });
  const hooked = ir(hooks(Pet));
  const rule = (before: Ir, after: Ir): [string, string] => {
    const found = diffApi(before, after).filter((change) => change.rule.startsWith("WEBHOOK"));
    assert.equal(found.length, 1, JSON.stringify(found));
    return [found[0]?.rule ?? "", found[0]?.bump.rust ?? ""];
  };

  assert.deepEqual(rule(plain, hooked), ["WEBHOOK-ADDED", "minor"]);
  assert.deepEqual(rule(hooked, plain), ["WEBHOOK-REMOVED", "major"]);
  assert.deepEqual(rule(hooked, ir(hooks(model("Other", { id: t.string() })))), ["WEBHOOK-PAYLOAD-CHANGED", "major"]);
  assert.deepEqual(rule(hooked, ir(hooks(Pet, hmacSignature({ header: "x-signature-256", encoding: "hex", signed: "{body}", secret: "text" })))), ["WEBHOOK-SIGNATURE-CHANGED", "major"]);
});

test("event streams: adding, removing or changing the events of an operation is major", () => {
  const stream = (events?: typeof Pet): SdkOptions => ({ ...BASE, operations: { ...operations, watchPets: get("/pets/events", events === undefined ? {} : { events }) } });
  const rule = (before: Ir, after: Ir): [string, string] => {
    const found = diffApi(before, after).filter((change) => change.rule.startsWith("EVENTS"));
    assert.equal(found.length, 1, JSON.stringify(found));
    return [found[0]?.rule ?? "", found[0]?.bump.java ?? ""];
  };
  const plain = ir(stream());
  const pets = ir(stream(Pet));

  assert.deepEqual(rule(plain, pets), ["EVENTS-ADDED", "major"]);
  assert.deepEqual(rule(pets, plain), ["EVENTS-REMOVED", "major"]);
  assert.deepEqual(rule(pets, ir({ ...BASE, operations: { ...operations, watchPets: get("/pets/events", { events: t.string() }) } })), ["EVENTS-CHANGED", "major"]);
});

test("long-running operations: adding the wait is minor, removing it major, another timing minor", async () => {
  const { poll } = await import("@sdkloom/core");
  const withWait = (wait?: ReturnType<typeof poll>): SdkOptions => ({
    ...BASE,
    operations: { ...operations, startPet: post("/pets/start", { returns: Pet, ...(wait === undefined ? {} : { wait }) }), getPetById: get("/pets/by/{id}", { path: { id: t.string() }, returns: Pet }) },
  });
  const rule = (before: Ir, after: Ir): [string, string] => {
    const found = diffApi(before, after).filter((change) => change.rule.startsWith("WAIT"));
    assert.equal(found.length, 1, JSON.stringify(found));
    return [found[0]?.rule ?? "", found[0]?.bump.csharp ?? ""];
  };
  const spec = { poll: "getPetById", param: "id", from: "id", field: "status", done: ["sold"] };
  const plain = ir(withWait());
  const waiting = ir(withWait(poll(spec)));

  assert.deepEqual(rule(plain, waiting), ["WAIT-ADDED", "minor"]);
  assert.deepEqual(rule(waiting, plain), ["WAIT-REMOVED", "major"]);
  assert.deepEqual(rule(waiting, ir(withWait(poll({ ...spec, intervalMs: 5000 })))), ["WAIT-CHANGED", "minor"]);
});

test("API versions: a new version is minor, a removed one major, and an operation that needs a newer version major", () => {
  const versioned = (values: readonly string[], since?: string): Ir =>
    ir({ ...BASE, apiVersions: { header: "api-version", values }, operations: { ...operations, watchPets: get("/pets/watch", { returns: Pet, ...(since === undefined ? {} : { since }) }) } });
  const rules = (before: Ir, after: Ir): [string, string][] => diffApi(before, after).map((change) => [change.rule, change.bump.python]);

  assert.deepEqual(rules(versioned(["1"]), versioned(["1", "2"])), [["API-VERSION-ADDED", "minor"]]);
  assert.deepEqual(rules(versioned(["1", "2"]), versioned(["2"])), [["API-VERSION-REMOVED", "major"]]);
  assert.deepEqual(rules(versioned(["1", "2"]), versioned(["1", "2"], "2")), [["SINCE-CHANGED", "major"]]);
  assert.deepEqual(rules(versioned(["1", "2"], "2"), versioned(["1", "2"])), [["SINCE-CHANGED", "minor"]]);
});

test("logic functions: adding one is minor, removing it or changing its inputs or result major", async () => {
  const { logic } = await import("@sdkloom/core");
  const fee = (returns = t.int(), country = true): SdkOptions => ({
    ...BASE,
    logic: [logic("feeCents", { input: country ? { amountCents: t.int(), country: t.string() } : { amountCents: t.int() }, returns }, (input) => input.amountCents)],
  });
  const plain = ir(BASE);
  const declared = ir(fee());
  const rule = (before: Ir, after: Ir): [string, string, string] => {
    const found = diffApi(before, after).filter((change) => change.rule.startsWith("LOGIC"));
    assert.equal(found.length, 1, JSON.stringify(found));
    return [found[0]?.rule ?? "", found[0]?.bump.go ?? "", found[0]?.message ?? ""];
  };

  assert.deepEqual(rule(plain, declared).slice(0, 2), ["LOGIC-ADDED", "minor"]);
  assert.deepEqual(rule(declared, plain).slice(0, 2), ["LOGIC-REMOVED", "major"]);
  assert.deepEqual(rule(declared, ir(fee(t.number()))), ["LOGIC-SIGNATURE-CHANGED", "major", "logic function feeCents is now (amountCents: int, country: string) → number instead of (amountCents: int, country: string) → int"]);
  assert.equal(rule(declared, ir(fee(t.int(), false)))[0], "LOGIC-SIGNATURE-CHANGED");
});

test("a field sent under another JSON name is a breaking behaviour change", () => {
  const mail = (wire?: string): SdkOptions => ({ ...BASE, operations: { ...operations, send: post("/mail", { body: model("Mail", { replyTo: t.string(wire === undefined ? {} : { wire }) }) }) } });
  const found = diffApi(ir(mail()), ir(mail("reply_to"))).filter((change) => change.rule === "FIELD-WIRE-CHANGED");

  assert.equal(found.length, 1);
  assert.deepEqual(found[0]?.bump, { typescript: "major", python: "major", java: "major", go: "major", rust: "major", csharp: "major" });
  assert.match(found[0]?.message ?? "", /now sent as reply_to instead of replyTo/);
  assert.deepEqual(diffApi(ir(mail("reply_to")), ir(mail("reply_to"))), []);
});

test("a query parameter or header sent under another name is a breaking behaviour change; a path parameter's wire name is not sent", () => {
  const list = (wire?: string): SdkOptions => {
    const named = (name: string): { wire?: string } => (wire === undefined ? {} : { wire: `${wire}${name}` });
    return {
      ...BASE,
      operations: {
        ...operations,
        search: get(`/shops/{${wire === undefined ? "shopId" : `${wire}shop`}}/items`, {
          path: { shopId: t.string(named("shop")) },
          query: { perPage: t.optional(t.int(named("page"))) },
          headers: { requestId: t.optional(t.string(named("request"))) },
        }),
      },
    };
  };
  const found = diffApi(ir(list()), ir(list("x_"))).filter((change) => change.rule === "PARAM-WIRE-CHANGED");

  assert.deepEqual(found.map((change) => change.path), ["operations.search.params.perPage", "operations.search.params.requestId"]);
  assert.deepEqual(diffApi(ir(list()), ir(list("x_"))).filter((change) => change.path.endsWith("shopId")), []);
  assert.deepEqual(found[0]?.bump, { typescript: "major", python: "major", java: "major", go: "major", rust: "major", csharp: "major" });
  assert.match(found[0]?.message ?? "", /parameter perPage is now sent as x_page instead of perPage/);
  assert.deepEqual(diffApi(ir(list("x_")), ir(list("x_"))), []);
});

test("a field that becomes a oneOf is a type change, and its variants are walked for request and response positions", () => {
  const mail = (to: Parameters<typeof model>[1]["to"]): SdkOptions => ({ ...BASE, operations: { ...operations, send: post("/mail", { body: model("Mail", { to }), returns: model("Sent", { to }) }) } });
  const before = ir(mail(t.string()));
  const after = ir(mail(t.oneOf(t.string(), t.list(model("Addr", { email: t.string() })))));
  const rules = diffApi(before, after).map((change) => change.rule);

  assert.ok(rules.includes("FIELD-TYPE-CHANGED"), rules.join(","));
  assert.ok(rules.includes("TYPE-ADDED"), rules.join(","));
  const widened = ir(mail(t.oneOf(t.string(), t.list(t.string()), t.map(t.string()))));
  const changes = diffApi(after, widened).filter((change) => change.path.startsWith("types.StringOrAddrList") || change.rule === "TYPE-REMOVED");
  assert.ok(changes.every((change) => change.bump.go === "major"), JSON.stringify(changes));
});

test("renaming the SDK, changing the API version header and adding or removing API versions are reported", () => {
  const versions = (header: string): SdkOptions => ({ ...BASE, apiVersions: { header, values: ["1"] } });
  const rules = (before: Ir, after: Ir): [string, string, string][] => diffApi(before, after).map((change) => [change.rule, change.path, change.bump.typescript]);

  assert.deepEqual(rules(ir(BASE), { ...ir(BASE), name: "Other" }), [["NAME-CHANGED", "name", "major"]]);
  assert.deepEqual(rules(ir(versions("api-version")), ir(versions("x-api-version"))), [["API-VERSION-HEADER-CHANGED", "apiVersions.header", "minor"]]);
  assert.deepEqual(rules(ir(BASE), ir(versions("api-version"))), [["API-VERSIONS-ADDED", "apiVersions", "minor"]]);
  assert.deepEqual(rules(ir(versions("api-version")), ir(BASE)), [["API-VERSIONS-REMOVED", "apiVersions", "major"]]);
  assert.deepEqual(rules(ir(versions("api-version")), ir(versions("api-version"))), []);
});

test("middleware added to or removed from the SDK-wide list or from one operation is a change", () => {
  const local = middleware("local", {}, async (req, next) => next(req));
  type List = readonly MiddlewareDef[];
  const scoped = (op: List, global: List = [bearer]): SdkOptions => ({ ...BASE, use: global, operations: { ...operations, getPet: get("/pets/{id}", { path: { id: t.string() }, returns: Pet, use: op }) } });
  const rules = (before: Ir, after: Ir): string[] => diffApi(before, after).filter((change) => change.rule.startsWith("MIDDLEWARE")).map((change) => `${change.rule} ${change.path}`);

  assert.deepEqual(rules(ir(BASE), ir({ ...BASE, use: [] })), ["MIDDLEWARE-REMOVED use.bearer"]);
  assert.deepEqual(rules(ir({ ...BASE, use: [] }), ir(BASE)), ["MIDDLEWARE-ADDED use.bearer"]);
  assert.deepEqual(rules(ir({ ...BASE, use: [bearer] }), ir({ ...BASE, use: [bearer, local] })), ["MIDDLEWARE-ADDED use.local"]);
  assert.deepEqual(rules(ir({ ...BASE, use: [bearer, local] }), ir({ ...BASE, use: [local, bearer] })), ["MIDDLEWARE-REORDERED use"]);
  assert.deepEqual(rules(ir(scoped([bearer])), ir(scoped([bearer, local]))), ["MIDDLEWARE-ADDED operations.getPet.use.local"]);
  assert.deepEqual(rules(ir(scoped([bearer])), ir(scoped([]))), ["MIDDLEWARE-REMOVED operations.getPet.use.bearer"]);
  assert.deepEqual(rules(ir(scoped([bearer])), ir(scoped([bearer]))), []);
  const middlewareBump = (before: Ir, after: Ir): string | undefined => diffApi(before, after).find((change) => change.rule.startsWith("MIDDLEWARE"))?.bump.rust;
  assert.equal(middlewareBump(ir(BASE), ir({ ...BASE, use: [] })), "major");
  assert.equal(middlewareBump(ir({ ...BASE, use: [] }), ir(BASE)), "minor");
});

test("an operation that loses its stability promise is major; a better one is minor", () => {
  const stability = (level: "stable" | "beta" | "experimental"): SdkOptions => ({ ...BASE, operations: { ...operations, getPet: get("/pets/{id}", { path: { id: t.string() }, returns: Pet, stability: level }) } });

  assert.deepEqual(diffApi(ir(stability("stable")), ir(stability("beta"))).map((change) => [change.rule, change.bump.go]), [["STABILITY-CHANGED", "major"]]);
  assert.deepEqual(diffApi(ir(stability("beta")), ir(stability("stable"))).map((change) => [change.rule, change.bump.go]), [["STABILITY-CHANGED", "minor"]]);
  assert.deepEqual(diffApi(ir(stability("experimental")), ir(stability("beta"))).map((change) => [change.rule, change.bump.go]), [["STABILITY-CHANGED", "minor"]]);
  assert.deepEqual(diffApi(ir(stability("beta")), ir(stability("beta"))), []);
});

test("a new query or header parameter breaks Rust callers, which build the params struct with every field", () => {
  const added = only(ir({ ...BASE, operations: { ...operations, getPet: get("/pets/{id}", { path: { id: t.string() }, query: { expand: t.optional(t.string()), fields: t.optional(t.string()) }, returns: Pet, errors: { 404: "NotFound" } }) } }));

  assert.equal(added.rule, "PARAM-ADDED");
  assert.equal(added.bump.rust, "major");
});

test("a webhook that is signed differently breaks verification", () => {
  const hooked = (header: string): SdkOptions => ({ ...BASE, webhooks: { petEvents: webhook({ payload: Pet, signature: hmacSignature({ header, encoding: "hex", signed: "{body}", secret: "text" }) }) } });
  const found = diffApi(ir(hooked("a")), ir(hooked("b"))).filter((change) => change.rule === "WEBHOOK-SIGNATURE-CHANGED");

  assert.deepEqual(found.map((change) => change.bump.rust), ["major"]);
});

test("an enum value added or removed inside a list, map, parameter, body, result or error is an enum change, not a type change", () => {
  const list = (values: readonly string[]): SdkOptions => withPet({ id: t.string(), name: t.string(), tags: t.list(t.enum(values)) });
  const nested = diffApi(ir(list(["a", "b"])), ir(list(["a", "b", "c"])));
  assert.deepEqual(nested.map((change) => [change.rule, change.path, change.bump.rust]), [["ENUM-VALUE-ADDED", "types.Pet.tags[]", "minor"]]);
  assert.deepEqual(diffApi(ir(list(["a", "b", "c"])), ir(list(["a", "b"]))).map((change) => change.rule), ["ENUM-VALUE-REMOVED"]);

  const labels = (values: readonly string[]): SdkOptions => withPet({ id: t.string(), name: t.string(), labels: t.map(t.enum(values)) });
  assert.deepEqual(diffApi(ir(labels(["a"])), ir(labels(["a", "b"]))).map((change) => change.path), ["types.Pet.labels{}"]);

  const param = (values: readonly string[]): SdkOptions => ({ ...BASE, operations: { ...operations, getPet: get("/pets/{id}", { path: { id: t.string() }, query: { expand: t.enum(values) }, returns: Pet }) } });
  assert.deepEqual(diffApi(ir(param(["a"])), ir(param(["a", "b"]))).map((change) => [change.rule, change.path]), [["ENUM-VALUE-ADDED", "operations.getPet.params.expand"]]);

  const body = (values: readonly string[]): SdkOptions => ({ ...BASE, operations: { ...operations, createPet: post("/pets", { body: t.list(t.enum(values)), returns: Pet }) } });
  assert.deepEqual(diffApi(ir(body(["a"])), ir(body(["a", "b"]))).map((change) => [change.rule, change.path]), [["ENUM-VALUE-ADDED", "operations.createPet.body[]"]]);

  const result = (values: readonly string[]): SdkOptions => ({ ...BASE, operations: { ...operations, listPets: get("/pets", { returns: t.list(t.enum(values)) }) } });
  assert.deepEqual(diffApi(ir(result(["a"])), ir(result(["a", "b"]))).map((change) => [change.rule, change.path]), [["ENUM-VALUE-ADDED", "operations.listPets.returns[]"]]);

  const failed = (values: readonly string[]): SdkOptions => ({ ...BASE, operations: { ...operations, getPet: get("/pets/{id}", { path: { id: t.string() }, returns: Pet, errors: { 404: { name: "NotFound", type: t.list(t.enum(values)) } } }) } });
  const errorChange = diffApi(ir(failed(["a"])), ir(failed(["a", "b"])))[0];
  assert.deepEqual([errorChange?.rule, errorChange?.path], ["ENUM-VALUE-ADDED", "operations.getPet.errors.404[]"]);

  // A list of another type is still a type change.
  assert.deepEqual(diffApi(ir(list(["a"])), ir(withPet({ id: t.string(), name: t.string(), tags: t.list(t.string()) }))).map((change) => change.rule), ["FIELD-TYPE-CHANGED"]);
});

test("a result that may now be null is major everywhere; one that no longer can be is major where the type changes", () => {
  const getPet = (returns: ReturnType<typeof t.nullable> | typeof Pet): Ir =>
    ir({ ...BASE, operations: { ...operations, getPet: get("/pets/{id}", { path: { id: t.string() }, query: { expand: t.optional(t.string()) }, returns, errors: { 404: "NotFound" } }) } });
  const nowNull = diffApi(ir(), getPet(t.nullable(Pet)));
  const notNull = diffApi(getPet(t.nullable(Pet)), ir());

  assert.deepEqual(nowNull.map((change) => change.rule), ["RETURNS-NULLABLE"]);
  assert.equal(nowNull[0]?.bump.typescript, "major");
  assert.deepEqual(notNull.map((change) => change.rule), ["RETURNS-NOT-NULLABLE"]);
  assert.deepEqual([notNull[0]?.bump.typescript, notNull[0]?.bump.go, notNull[0]?.bump.rust, notNull[0]?.bump.csharp], ["minor", "major", "major", "major"]);
});

test("how an operation talks HTTP: encoding, media types, optional results, response headers and multipart parts", () => {
  const with_ = (operation: ReturnType<typeof post>, extra: Record<string, ReturnType<typeof post>> = {}): Ir => ir({ ...BASE, operations: { ...operations, probe: operation, ...extra } });
  const rules = (before: Ir, after: Ir, _unused = ""): [string, string][] =>
    diffApi(before, after)
      .filter((change) => change.path.startsWith("operations.probe"))
      .map((change): [string, string] => [change.rule, change.bump.typescript]);
  const json = with_(post("/probe", { body: NewPet, returns: Pet }));

  assert.deepEqual(rules(json, with_(post("/probe", { form: NewPet, returns: Pet })), ""), [["BODY-ENCODING-CHANGED", "major"]]);
  assert.deepEqual(rules(json, with_(post("/probe", { body: NewPet, contentType: "application/merge-patch+json", returns: Pet })), ""), [["CONTENT-TYPE-CHANGED", "major"]]);
  assert.deepEqual(rules(json, with_(post("/probe", { body: NewPet, returns: Pet, accept: "application/vnd.api+json" })), ""), [["ACCEPT-CHANGED", "major"]]);
  assert.deepEqual(rules(json, with_(post("/probe", { body: NewPet, returns: t.optional(Pet) })), ""), [["RETURNS-OPTIONAL-CHANGED", "major"]]);
  assert.deepEqual(rules(with_(post("/probe", { body: NewPet, returns: t.optional(Pet) })), json, ""), [["RETURNS-OPTIONAL-CHANGED", "minor"]]);

  const plain = with_(head("/probe", {}));
  const headers = (declared: Record<string, ReturnType<typeof t.string>>): Ir => with_(head("/probe", { responseHeaders: declared }));
  assert.deepEqual(rules(plain, headers({ etag: t.string() }), ""), [["RESPONSE-HEADER-ADDED", "minor"]]);
  assert.deepEqual(rules(headers({ etag: t.string() }), plain, ""), [["RESPONSE-HEADER-REMOVED", "major"]]);
  assert.deepEqual(rules(headers({ etag: t.string() }), headers({ etag: t.string({ wire: "ETag" }) }), ""), [["RESPONSE-HEADER-CHANGED", "major"]]);
  assert.deepEqual(rules(plain, with_(optionsOp("/probe", {})), ""), [["ENDPOINT-CHANGED", "minor"]]);
});

test("multipart parts: naming, requiring and removing them", () => {
  const form = (parts?: Parameters<typeof t.multipart>[0]): Ir => ir({ ...BASE, operations: { ...operations, probe: post("/probe", { body: t.multipart(parts) }) } });
  const rules = (before: Ir, after: Ir): [string, string][] =>
    diffApi(before, after)
      .filter((change) => change.path.startsWith("operations.probe"))
      .map((change): [string, string] => [change.rule, change.bump.go]);
  const typed = form({ caption: part.field({ optional: true }), file: part.file() });

  assert.deepEqual(rules(form(), typed), [["MULTIPART-PARTS-CHANGED", "major"]]);
  assert.deepEqual(rules(typed, form()), [["MULTIPART-PARTS-CHANGED", "minor"]]);
  assert.deepEqual(rules(typed, form({ file: part.file() })), [["MULTIPART-PART-REMOVED", "major"]]);
  assert.deepEqual(rules(typed, form({ caption: part.field(), file: part.file() })), [["MULTIPART-PART-REQUIRED", "major"]]);
  assert.deepEqual(rules(typed, form({ caption: part.field({ optional: true }), file: part.file({ optional: true }) })), [["MULTIPART-PART-OPTIONAL", "minor"]]);
  assert.deepEqual(rules(typed, form({ caption: part.file(), file: part.file() })), [["MULTIPART-PART-CHANGED", "major"]]);
  assert.deepEqual(rules(typed, form({ caption: part.field({ optional: true }), file: part.file(), extra: part.field() })), [["MULTIPART-PART-ADDED", "major"]]);
  assert.deepEqual(rules(typed, form({ caption: part.field({ optional: true }), file: part.file(), extra: part.field({ optional: true }) })), [["MULTIPART-PART-ADDED", "minor"]]);
});
