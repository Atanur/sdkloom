// The type system fixture (issue #30): recursive and mutually recursive models, a recursive union and oneOf,
// t.unknown(), t.date(), t.uuid(), t.datetime(), bytes inside JSON, oneOf object variants told apart by their required
// fields, and oneOf bodies and results. Every generator must generate code that compiles from it.

import { extract, get, model, post, put, sdk, t, union, type ModelType, type Type } from "@sdkloom/core";
import type { Ir } from "@sdkloom/ir";

interface TreeShape {
  readonly label: string;
  readonly children: readonly TreeShape[];
  readonly parent: TreeShape | null | undefined;
  readonly next: TreeShape | undefined;
}

/** A tree: children through a list, a parent that may be absent or null, and a sibling held in place. */
const Tree: ModelType<TreeShape> = model("Tree", {
  label: t.string(),
  children: t.list(t.lazy(() => Tree)),
  parent: t.optional(t.nullable(t.lazy(() => Tree))),
  next: t.optional(t.lazy(() => Tree)),
});

// Mutual recursion: a folder holds files, a file points back to its folder (required, but it may be null).
const Folder: Type<unknown> = model("Folder", { name: t.string(), files: t.list(t.lazy(() => File)), parent: t.optional(t.lazy(() => Folder)) });
const File: Type<unknown> = model("File", { name: t.string(), folder: t.nullable(t.lazy(() => Folder)) });

// A recursive union: a sum holds two required expressions, and a literal ends the recursion.
const Literal = model("Literal", { value: t.number() });
const Sum: ModelType<unknown> = model("Sum", { left: t.lazy(() => Expr), right: t.lazy(() => Expr) });
const Expr: Type<unknown> = union("Expr", "op", { lit: Literal, sum: Sum });

// A recursive oneOf with two object variants told apart by their required fields (field and equals, or op and clauses).
const Condition = model("Condition", { field: t.string(), equals: t.string() });
const Group: ModelType<unknown> = model("Group", { op: t.enum(["and", "or"]), clauses: t.list(t.lazy(() => Clause)) });
const Clause: Type<unknown> = t.oneOf(Condition, Group, { name: "Clause", doc: "A condition or a group of clauses." });

// A oneOf of two models and a string, used as a whole result.
const User = model("User", { id: t.uuid(), email: t.string() });
const Team = model("Team", { id: t.uuid(), members: t.list(t.uuid()) });
const Principal = t.oneOf(User, Team, t.string(), { name: "Principal" });

/** Every new primitive in a model field: plain, optional, nullable, in lists and maps. */
const Sample = model("Sample", {
  on: t.date(),
  at: t.datetime(),
  id: t.uuid(),
  data: t.unknown(),
  maybe: t.optional(t.nullable(t.unknown())),
  items: t.list(t.unknown()),
  extra: t.map(t.unknown()),
  blob: t.bytes(),
  blobs: t.optional(t.list(t.bytes())),
  due: t.optional(t.date()),
  owner: t.nullable(t.uuid()),
  history: t.list(t.datetime()),
});

export const typesDefinition = sdk("Types", {
  servers: { production: "https://types.example.com" },
  operations: {
    getTree: get("/trees/{id}", { path: { id: t.uuid() }, query: { since: t.optional(t.date()), at: t.optional(t.datetime()) }, returns: Tree }),
    putFolder: post("/folders", { body: Folder, returns: File }),
    evaluate: post("/expr", { body: Expr, returns: Expr }),
    search: post("/search", { body: Clause, returns: Clause }),
    searchMany: post("/search/many", { body: t.list(Clause), returns: t.list(Clause) }),
    whoami: get("/me", { returns: Principal }),
    putSample: put("/samples/{id}", { path: { id: t.uuid() }, headers: { "x-trace-id": t.optional(t.uuid()) }, body: Sample, returns: Sample }),
    getRaw: get("/raw", { returns: t.unknown() }),
    putRaw: post("/raw", { body: t.unknown(), returns: t.list(t.unknown()) }),
  },
});

export function typesIr(): Ir {
  return extract(typesDefinition).ir;
}
