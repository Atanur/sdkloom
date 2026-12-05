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
import type { PrimitiveName } from "./ir.ts";

const PRIMITIVES: ReadonlySet<string> = new Set<PrimitiveName>([
  "string",
  "int",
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
  checkFields(node["fields"], `${path}.fields`, context);
}

/** Checks a list of fields (object fields or middleware config) at `path`. */
export function checkFields(value: unknown, path: string, context: TypeContext): void {
  const track = createDuplicateTracker("field", context.report);
  listAt(value, path, context.report).forEach((field, index) => {
    const fieldPath = `${path}[${index}]`;
    if (!isRecord(field)) {
      context.report(fieldPath, "must be an object");
      return;
    }
    if (isNonEmptyString(field["name"])) track(field["name"], `${fieldPath}.name`);
    else context.report(`${fieldPath}.name`, "must be a non-empty string");
    checkTypeNode(field["type"], `${fieldPath}.type`, context);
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
      checkTypeNode(node["item"], `${path}.item`, context);
      return;
    case "map":
      checkTypeNode(node["value"], `${path}.value`, context);
      return;
    case "object":
      checkObject(node, path, context);
      return;
    case "union":
      checkUnion(node, path, context);
      return;
    case "ref": {
      const name = node["name"];
      if (typeof name !== "string" || !context.kinds.has(name)) context.report(path, `unknown type ${String(name)}`);
      return;
    }
    default:
      context.report(path, `unknown kind ${String(node["kind"])}`);
  }
}
