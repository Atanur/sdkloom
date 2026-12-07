// Validates IR type nodes (docs/02-architecture.md, IR section).

import {
  checkBoolean,
  checkOptionalText,
  createDuplicateTracker,
  isNonEmptyString,
  isRecord,
  listAt,
  type Report,
} from "./checks.ts";
import type { PrimitiveName, TypeNode } from "./ir.ts";
import { NOT_ONE_OF_PRIMITIVES, variantKind } from "./one-of.ts";

const PRIMITIVES: ReadonlySet<string> = new Set<PrimitiveName>([
  "string",
  "int",
  "int64",
  "number",
  "bool",
  "decimal",
  "datetime",
  "bytes",
  "stream",
  "multipart",
  "secret",
]);

export interface TypeContext {
  readonly report: Report;
  /** Named type → its kind ("object", "union", …). */
  readonly kinds: ReadonlyMap<string, unknown>;
}

export interface TypeCheckOptions {
  /** `stream` is only allowed as an operation body or result. */
  readonly allowStream?: boolean;
  /** `multipart` is only allowed as an operation body. */
  readonly allowMultipart?: boolean;
  /** A reference to a oneOf is only allowed as the type of a model field, or of the items of a list or map field. */
  readonly allowOneOf?: boolean;
}

function checkPrimitive(node: Record<string, unknown>, path: string, context: TypeContext, options: TypeCheckOptions): void {
  const name = node["name"];
  if (typeof name !== "string" || !PRIMITIVES.has(name)) {
    context.report(path, `unknown primitive ${String(name)}`);
  } else if (name === "stream" && options.allowStream !== true) {
    context.report(path, "stream is only allowed as an operation body or result");
  } else if (name === "multipart" && options.allowMultipart !== true) {
    context.report(path, "multipart is only allowed as an operation body");
  }
}

function checkEnum(node: Record<string, unknown>, path: string, context: TypeContext): void {
  const values = listAt(node["values"], `${path}.values`, context.report);
  if (Array.isArray(node["values"]) && values.length === 0) context.report(`${path}.values`, "must list at least one value");
  const track = createDuplicateTracker("value", context.report);
  values.forEach((value, index) => {
    const valuePath = `${path}.values[${index}]`;
    if (isNonEmptyString(value)) track(value, valuePath);
    else context.report(valuePath, "must be a non-empty string");
  });
}

function checkObject(node: Record<string, unknown>, path: string, context: TypeContext): void {
  checkFields(node["fields"], `${path}.fields`, context, true);
}

/** Wire names: non-empty, and no two fields of a model share the JSON name they are sent under. */
function checkWireNames(fields: readonly unknown[], path: string, report: Report): void {
  // Only clashes that involve a wire name are reported here; plain duplicate names have their own message.
  const seen = new Map<string, { readonly name: string; readonly renamed: boolean }>();
  fields.forEach((field, index) => {
    if (!isRecord(field) || !isNonEmptyString(field["name"])) return;
    const fieldPath = `${path}[${index}]`;
    if ("wire" in field && !isNonEmptyString(field["wire"])) report(`${fieldPath}.wire`, "must be a non-empty string");
    const wire = isNonEmptyString(field["wire"]) ? field["wire"] : field["name"];
    const renamed = "wire" in field;
    const owner = seen.get(wire);
    if (owner === undefined) seen.set(wire, { name: field["name"], renamed });
    else if (renamed || owner.renamed) report(`${fieldPath}.${renamed ? "wire" : "name"}`, `JSON name ${wire} is already used by field ${owner.name}`);
  });
}

/** Checks a list of fields (object fields or middleware config) at `path`. */
export function checkFields(value: unknown, path: string, context: TypeContext, model = false): void {
  const track = createDuplicateTracker("field", context.report);
  const fields = listAt(value, path, context.report);
  if (model) checkWireNames(fields, path, context.report);
  fields.forEach((field, index) => {
    const fieldPath = `${path}[${index}]`;
    if (!isRecord(field)) {
      context.report(fieldPath, "must be an object");
      return;
    }
    if (!model && "wire" in field) context.report(`${fieldPath}.wire`, "only model fields have a wire name");
    if (isNonEmptyString(field["name"])) track(field["name"], `${fieldPath}.name`);
    else context.report(`${fieldPath}.name`, "must be a non-empty string");
    checkTypeNode(field["type"], `${fieldPath}.type`, context, { allowOneOf: model });
    checkBoolean(field, "optional", fieldPath, context.report);
    checkBoolean(field, "nullable", fieldPath, context.report);
    checkOptionalText(field, "doc", fieldPath, context.report);
    checkOptionalText(field, "deprecated", fieldPath, context.report);
  });
}

function checkUnion(node: Record<string, unknown>, path: string, context: TypeContext): void {
  if (!isNonEmptyString(node["discriminator"])) context.report(`${path}.discriminator`, "must be a non-empty string");
  const track = createDuplicateTracker("tag", context.report);
  const variants = listAt(node["variants"], `${path}.variants`, context.report);
  if (Array.isArray(node["variants"]) && variants.length === 0) context.report(`${path}.variants`, "must list at least one variant");
  variants.forEach((variant, index) => {
    const variantPath = `${path}.variants[${index}]`;
    if (!isRecord(variant)) {
      context.report(variantPath, "must be an object");
      return;
    }
    if (isNonEmptyString(variant["tag"])) track(variant["tag"], `${variantPath}.tag`);
    else context.report(`${variantPath}.tag`, "must be a non-empty string");

    const typeName = variant["type"];
    if (typeof typeName !== "string" || !context.kinds.has(typeName)) {
      context.report(`${variantPath}.type`, `unknown type ${String(typeName)}`);
    } else if (context.kinds.get(typeName) !== "object") {
      context.report(`${variantPath}.type`, `${typeName} is not an object type`);
    }
  });
}

/** oneOf: at least two variants, each a type with a JSON kind of its own (a string, a list, a model, ...). */
function checkOneOf(node: Record<string, unknown>, path: string, context: TypeContext): void {
  const variants = listAt(node["variants"], `${path}.variants`, context.report);
  if (Array.isArray(node["variants"]) && variants.length < 2) context.report(`${path}.variants`, "must list at least two variants");
  const kinds = new Map<string, number>();
  variants.forEach((variant, index) => {
    const variantPath = `${path}.variants[${index}]`;
    checkTypeNode(variant, variantPath, context);
    if (!isRecord(variant)) return;
    if (variant["kind"] === "primitive" && NOT_ONE_OF_PRIMITIVES.has(variant["name"] as PrimitiveName)) {
      context.report(variantPath, `${String(variant["name"])} cannot be a oneOf variant: it has no single JSON kind`);
      return;
    }
    const kind = variantKind(variant as unknown as TypeNode, (name) => {
      const found = context.kinds.get(name);
      return typeof found === "string" ? found : undefined;
    });
    if (kind === undefined) {
      if (variant["kind"] !== "ref" || context.kinds.has(String(variant["name"]))) context.report(variantPath, `a ${String(variant["kind"])} cannot be a oneOf variant`);
      return;
    }
    const first = kinds.get(kind);
    if (first === undefined) kinds.set(kind, index);
    else context.report(variantPath, `variants ${first} and ${index} are both a JSON ${kind}, so a value could not be told apart`);
  });
}

export function checkTypeNode(node: unknown, path: string, context: TypeContext, options: TypeCheckOptions = {}): void {
  if (!isRecord(node)) {
    context.report(path, "must be a type");
    return;
  }
  switch (node["kind"]) {
    case "primitive":
      checkPrimitive(node, path, context, options);
      return;
    case "enum":
      checkEnum(node, path, context);
      return;
    case "list":
      checkTypeNode(node["item"], `${path}.item`, context, { allowOneOf: options.allowOneOf === true });
      return;
    case "map":
      checkTypeNode(node["value"], `${path}.value`, context, { allowOneOf: options.allowOneOf === true });
      return;
    case "object":
      checkObject(node, path, context);
      return;
    case "oneOf":
      checkOneOf(node, path, context);
      return;
    case "union":
      checkUnion(node, path, context);
      return;
    case "ref": {
      const name = node["name"];
      if (typeof name !== "string" || !context.kinds.has(name)) context.report(path, `unknown type ${String(name)}`);
      else if (context.kinds.get(name) === "oneOf" && options.allowOneOf !== true) context.report(path, `${name} is a oneOf, which is only allowed as the type of a model field`);
      return;
    }
    default:
      context.report(path, `unknown kind ${String(node["kind"])}`);
  }
}
