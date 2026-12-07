// What happens to an OpenAPI document before it is imported: the author's overlay is applied (renames, docs, exclusions)
// and a subset of its operations is selected. Both work on a copy of the document, so the overlay is a separate file that
// is applied again, unchanged, to every new version of the document.

import type { Diagnostics } from "./diagnostics.ts";
import { isRecord, type Schema } from "./schemas.ts";

export class OpenApiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OpenApiError";
  }
}

export interface OperationOverlay {
  /** The operation's method name in the SDK. */
  readonly name?: string;
  readonly doc?: string;
  /** Leave the operation out of the SDK. */
  readonly exclude?: boolean;
  readonly deprecated?: boolean;
}

export interface ModelOverlay {
  /** The model's constant (and model name) in the SDK. */
  readonly name?: string;
  readonly doc?: string;
  /** Docs for fields of the model, by property name. */
  readonly fields?: Readonly<Record<string, string>>;
}

/** The subset of the API a focused SDK keeps: an operation is kept when it matches any entry of any list. */
export interface Selection {
  /** Operations with one of these tags. */
  readonly tags: readonly string[];
  /** Operations by operationId or `METHOD /path`. */
  readonly operations: readonly string[];
  /** Operations that use one of these component schemas, directly or through other schemas. */
  readonly models: readonly string[];
}

/** Hand-written changes that survive re-importing a newer document. */
export interface Overlay {
  /** By operationId or `METHOD /path` in the document. */
  readonly operations: Readonly<Record<string, OperationOverlay>>;
  /** By component schema name in the document. */
  readonly models: Readonly<Record<string, ModelOverlay>>;
  readonly info: { readonly title?: string; readonly description?: string };
  /** A subset kept by default; the command line adds to it. */
  readonly select: Selection;
  /** Diagnostics the author accepts, so --strict passes: a code, or `code:location`. */
  readonly acknowledge: readonly string[];
}

export const EMPTY_SELECTION: Selection = { tags: [], operations: [], models: [] };
export const EMPTY_OVERLAY: Overlay = { operations: {}, models: {}, info: {}, select: EMPTY_SELECTION, acknowledge: [] };

function objectOf(value: unknown, what: string, allowed: readonly string[]): Record<string, unknown> {
  if (!isRecord(value)) throw new OpenApiError(`overlay: ${what} must be an object`);
  const unknown = Object.keys(value).filter((name) => !allowed.includes(name));
  if (unknown.length > 0) throw new OpenApiError(`overlay: ${what} has unknown ${unknown.length === 1 ? "key" : "keys"} ${unknown.join(", ")} (known: ${allowed.join(", ")})`);
  return { ...value };
}

function stringOf(value: unknown, what: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new OpenApiError(`overlay: ${what} must be a non-empty string`);
  return value;
}

function stringsOf(value: unknown, what: string): readonly string[] {
  if (!Array.isArray(value)) throw new OpenApiError(`overlay: ${what} must be a list of strings`);
  return value.map((entry, index) => stringOf(entry, `${what}[${index}]`));
}

function booleanOf(value: unknown, what: string): boolean {
  if (typeof value !== "boolean") throw new OpenApiError(`overlay: ${what} must be true or false`);
  return value;
}

function entries<T>(value: unknown, what: string, read: (entry: unknown, where: string) => T): Readonly<Record<string, T>> {
  if (!isRecord(value)) throw new OpenApiError(`overlay: ${what} must be an object`);
  return Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, read(entry, `${what}.${name}`)] as const));
}

/** Reads an overlay (already parsed from JSON); a mistake in it is named, since a typo would otherwise be ignored silently. */
export function parseOverlay(value: unknown): Overlay {
  const top = objectOf(value, "the overlay", ["operations", "models", "info", "select", "acknowledge"]);
  const info = top["info"] === undefined ? {} : objectOf(top["info"], "info", ["title", "description"]);
  const select = top["select"] === undefined ? {} : objectOf(top["select"], "select", ["tags", "operations", "models"]);
  return {
    operations:
      top["operations"] === undefined
        ? {}
        : entries(top["operations"], "operations", (entry, where): OperationOverlay => {
            const operation = objectOf(entry, where, ["name", "doc", "exclude", "deprecated"]);
            return {
              ...(operation["name"] === undefined ? {} : { name: stringOf(operation["name"], `${where}.name`) }),
              ...(operation["doc"] === undefined ? {} : { doc: stringOf(operation["doc"], `${where}.doc`) }),
              ...(operation["exclude"] === undefined ? {} : { exclude: booleanOf(operation["exclude"], `${where}.exclude`) }),
              ...(operation["deprecated"] === undefined ? {} : { deprecated: booleanOf(operation["deprecated"], `${where}.deprecated`) }),
            };
          }),
    models:
      top["models"] === undefined
        ? {}
        : entries(top["models"], "models", (entry, where): ModelOverlay => {
            const model = objectOf(entry, where, ["name", "doc", "fields"]);
            return {
              ...(model["name"] === undefined ? {} : { name: stringOf(model["name"], `${where}.name`) }),
              ...(model["doc"] === undefined ? {} : { doc: stringOf(model["doc"], `${where}.doc`) }),
              ...(model["fields"] === undefined ? {} : { fields: entries(model["fields"], `${where}.fields`, (field, at) => stringOf(field, at)) }),
            };
          }),
    info: {
      ...(info["title"] === undefined ? {} : { title: stringOf(info["title"], "info.title") }),
      ...(info["description"] === undefined ? {} : { description: stringOf(info["description"], "info.description") }),
    },
    select: {
      tags: select["tags"] === undefined ? [] : stringsOf(select["tags"], "select.tags"),
      operations: select["operations"] === undefined ? [] : stringsOf(select["operations"], "select.operations"),
      models: select["models"] === undefined ? [] : stringsOf(select["models"], "select.models"),
    },
    acknowledge: top["acknowledge"] === undefined ? [] : stringsOf(top["acknowledge"], "acknowledge"),
  };
}

/** The union of two selections: what the overlay keeps plus what the command line asks for. */
export function mergeSelections(a: Selection, b: Selection): Selection {
  const join = (x: readonly string[], y: readonly string[]): readonly string[] => [...new Set([...x, ...y])];
  return { tags: join(a.tags, b.tags), operations: join(a.operations, b.operations), models: join(a.models, b.models) };
}

export interface Prepared {
  readonly document: Schema;
  /** Component schema name → the name the overlay gives its model. */
  readonly modelNames: ReadonlyMap<string, string>;
  readonly operations: { readonly total: number; readonly selected: number };
  /** Overlay entries that matched something in the document. */
  readonly applied: number;
}

const SCHEMA_REF = "#/components/schemas/";
const HTTP_METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];

type Mutable = Record<string, unknown>;

const mutable = (value: unknown): Mutable | undefined => (isRecord(value) ? (value as Mutable) : undefined);

/** The value a local `#/…` reference points at, or undefined. */
function pointer(document: Schema, ref: string): unknown {
  let target: unknown = document;
  for (const part of ref.slice(2).split("/")) target = isRecord(target) ? target[part.replace(/~1/g, "/").replace(/~0/g, "~")] : undefined;
  return target;
}

/** A path item that is a local $ref becomes a copy of what it points at (its own keys win), so its operations can be changed or removed. */
function inlined(document: Schema, value: unknown): unknown {
  if (!isRecord(value) || typeof value["$ref"] !== "string" || !value["$ref"].startsWith("#/")) return value;
  const target = pointer(document, value["$ref"]);
  if (!isRecord(target)) return value;
  const { $ref: _ref, ...own } = value;
  return { ...structuredClone(target), ...own };
}

/** Component schemas an operation uses, directly or through other schemas, parameters and responses (local $refs followed). */
function usedSchemas(document: Schema, roots: readonly unknown[]): ReadonlySet<string> {
  const used = new Set<string>();
  const seen = new Set<string>();
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (!isRecord(node)) return;
    const ref = node["$ref"];
    if (typeof ref === "string" && ref.startsWith("#/") && !seen.has(ref)) {
      seen.add(ref);
      if (ref.startsWith(SCHEMA_REF)) used.add(ref.slice(SCHEMA_REF.length));
      visit(pointer(document, ref));
    }
    Object.values(node).forEach(visit);
  };
  roots.forEach(visit);
  return used;
}

/** Applies the overlay and the selection to a copy of the document; names in either that match nothing are reported. */
export function prepare(source: Schema, overlay: Overlay, selection: Selection, diagnostics: Diagnostics): Prepared {
  const document = structuredClone(source) as Mutable;
  let applied = 0;

  const info = mutable(document["info"]) ?? {};
  document["info"] = info;
  if (overlay.info.title !== undefined) info["title"] = overlay.info.title;
  if (overlay.info.description !== undefined) info["description"] = overlay.info.description;
  applied += Object.keys(overlay.info).length;

  const schemas = mutable(mutable(document["components"])?.["schemas"]) ?? {};
  const modelNames = new Map<string, string>();
  for (const [name, change] of Object.entries(overlay.models)) {
    const schema = mutable(schemas[name]);
    if (schema === undefined) {
      diagnostics.add("overlay-unused", name, `the overlay changes model ${name}, but the document has no component schema of that name`);
      continue;
    }
    applied += 1;
    if (change.name !== undefined) modelNames.set(name, change.name);
    if (change.doc !== undefined) schema["description"] = change.doc;
    const properties = mutable(schema["properties"]) ?? {};
    for (const [field, doc] of Object.entries(change.fields ?? {})) {
      const property = mutable(properties[field]);
      if (property === undefined) diagnostics.add("overlay-unused", `${name}.${field}`, `the overlay documents field ${name}.${field}, but the schema has no such property`);
      else if (typeof property["$ref"] === "string") diagnostics.add("overlay-field-ref", `${name}.${field}`, `the description of ${name}.${field} was not used: the field has the type of a referenced schema`);
      else property["description"] = doc;
    }
  }

  const selecting = selection.tags.length + selection.operations.length + selection.models.length > 0;
  for (const model of selection.models) {
    if (schemas[model] === undefined) throw new OpenApiError(`--models ${model}: the document has no component schema of that name`);
  }
  const matched = { tags: new Set<string>(), operations: new Set<string>(), models: new Set<string>() };
  const overlaid = new Set<string>();
  const paths = mutable(document["paths"]) ?? {};
  let total = 0;
  let selected = 0;
  for (const [path, value] of Object.entries(paths)) {
    const pathItem = mutable(inlined(source, value));
    if (pathItem === undefined) continue;
    paths[path] = pathItem;
    for (const method of HTTP_METHODS) {
      const operation = mutable(pathItem[method]);
      if (operation === undefined) continue;
      total += 1;
      const ids = [typeof operation["operationId"] === "string" ? operation["operationId"] : undefined, `${method.toUpperCase()} ${path}`].filter((id): id is string => id !== undefined);
      const found = ids.map((id) => ({ id, edit: overlay.operations[id] })).find((entry) => entry.edit !== undefined);
      if (found !== undefined) overlaid.add(found.id);
      const tags = Array.isArray(operation["tags"]) ? operation["tags"].filter((tag): tag is string => typeof tag === "string") : [];
      const reached = selection.models.length === 0 ? new Set<string>() : usedSchemas(document as Schema, [operation, pathItem["parameters"]]);
      const keep =
        !selecting ||
        tags.some((tag) => selection.tags.includes(tag)) ||
        ids.some((id) => selection.operations.includes(id)) ||
        selection.models.some((model) => reached.has(model));
      tags.filter((tag) => selection.tags.includes(tag)).forEach((tag) => matched.tags.add(tag));
      ids.filter((id) => selection.operations.includes(id)).forEach((id) => matched.operations.add(id));
      selection.models.filter((model) => reached.has(model)).forEach((model) => matched.models.add(model));
      const edit = found?.edit;
      if (!keep || edit?.exclude === true) {
        delete pathItem[method];
        continue;
      }
      selected += 1;
      if (edit?.name !== undefined) operation["operationId"] = edit.name;
      if (edit?.doc !== undefined) operation["summary"] = edit.doc;
      if (edit?.deprecated === true) operation["deprecated"] = true;
      if (edit?.deprecated === false) delete operation["deprecated"];
    }
    if (!HTTP_METHODS.some((method) => pathItem[method] !== undefined)) delete paths[path];
  }
  for (const id of Object.keys(overlay.operations)) {
    if (!overlaid.has(id)) diagnostics.add("overlay-unused", id, `the overlay changes operation ${id}, but the document has no operation with that operationId or method and path`);
  }
  applied += overlaid.size;

  if (selecting) {
    const unmatched = [
      ...selection.tags.filter((tag) => !matched.tags.has(tag)).map((tag) => `tag ${tag}`),
      ...selection.operations.filter((id) => !matched.operations.has(id)).map((id) => `operation ${id}`),
      ...selection.models.filter((model) => !matched.models.has(model)).map((model) => `model ${model}`),
    ];
    if (unmatched.length > 0) throw new OpenApiError(`the selection matches no operation for: ${unmatched.join(", ")}`);
  }
  if (selected === 0 && total > 0) throw new OpenApiError("no operation is left after the selection and the overlay's exclusions");
  return { document: document as Schema, modelNames, operations: { total, selected }, applied };
}
