// src/models.ts: one interface and one forward-compatible decoder per named type.

import { createCodeWriter, type CodeWriter } from "@sdkloom/codegen";
import { holdsSecret, kindOfVariant, objectVariants, wireName, wireTypes, type Field, type Ir, type NamedType, type ObjectType, type OneOfType, type TypeNode, type UnionType } from "@sdkloom/ir";
import { docComment, importLine, memberDoc, propertyKey, quote, usedNames } from "./naming.ts";
import { decoderExpr, encoderFn, fieldDecoderExpr, tsType, UNKNOWN_VARIANT } from "./types.ts";

export const MODEL_HELPERS = ["asArray", "asBoolean", "asDecimal", "asEnum", "asInt64", "asInteger", "asMap", "asNumber", "asObject", "asString", "asBytes", "asDate", "asDateTime", "asPresent", "asUnknown", "asUuid", "encodeArray", "encodeMap", "field", "hasKeys", "jsonKind", "omit", "oneOfMismatch", "redactFields", "UnknownValue"];

function emitObject(writer: CodeWriter, named: NamedType, node: ObjectType, wired: ReadonlySet<string>): void {
  docComment(writer, memberDoc(named.doc, named.deprecated));
  writer
    .line(`export interface ${named.name} {`)
    .indent((body) => {
      node.fields.forEach((field) => {
        docComment(body, memberDoc(field.doc, field.deprecated));
        body.line(`readonly ${propertyKey(field.name)}${field.optional ? "?" : ""}: ${tsType(field.type)}${field.nullable ? " | null" : ""};`);
      });
    })
    .line("}")
    .line();

  writer
    .line(`export function decode${named.name}(value: unknown, path = "$"): ${named.name} {`)
    .indent((body) => {
      body.line("const object = asObject(value, path);");
      node.fields.forEach((field, index) => {
        const decoder = fieldDecoderExpr(field.type, `types.${named.name}.${field.name}`);
        const flags = `{ optional: ${field.optional}, nullable: ${field.nullable} }`;
        body.line(`const f${index} = field(object, ${quote(wireName(field))}, path, ${decoder}, ${flags}) as ${named.name}[${quote(field.name)}];`);
      });
      const secrets = node.fields.filter((field) => holdsSecret(field.type)).map((field) => quote(field.name));
      // The model stays a plain object; redactFields only makes console.log show [REDACTED] for its secret fields.
      body
        .line(secrets.length === 0 ? "return {" : "return redactFields({")
        .indent((result) => {
          // Unknown fields come back through the spread; optional fields that cannot be null are left out of it, so a
          // null the decoder read as absent does not return.
          // The wire name of a renamed field is left out too: its value comes back under the field's own name.
          const left = node.fields.filter((field) => (field.optional && !field.nullable) || wireName(field) !== field.name).map((field) => quote(wireName(field)));
          result.line(left.length === 0 ? "...object," : `...(omit(object, [${[...new Set(left)].join(", ")}])),`);
          node.fields.forEach((field, index) => {
            const key = propertyKey(field.name);
            result.line(field.optional ? `...(f${index} === undefined ? {} : { ${key}: f${index} }),` : `${key}: f${index},`);
          });
        })
        .line(secrets.length === 0 ? "};" : `}, [${secrets.join(", ")}]);`);
    })
    .line("}")
    .line();
  if (wired.has(named.name)) emitObjectEncoder(writer, named, node, wired);
}

/** One field as it is sent: under its wire name, with nested values encoded; absent stays absent. */
function encodedField(field: Field, wired: ReadonlySet<string>): string {
  const read = `value[${quote(field.name)}]`;
  const encode = encoderFn(field.type, wired);
  const call = encode === undefined ? read : `${encode.includes("=>") ? `(${encode})` : encode}(${read})`;
  const present = field.nullable && encode !== undefined ? `${read} === null ? null : ${call}` : call;
  const entry = `${propertyKey(wireName(field))}: ${present}`;
  return field.optional ? `...(${read} === undefined ? {} : { ${entry} }),` : `${entry},`;
}

/** encode<Name>: the model as the JSON it is sent as; fields it does not know are kept. */
function emitObjectEncoder(writer: CodeWriter, named: NamedType, node: ObjectType, wired: ReadonlySet<string>): void {
  const touched = node.fields.filter((field) => wireName(field) !== field.name || encoderFn(field.type, wired) !== undefined);
  const renamed = node.fields.filter((field) => wireName(field) !== field.name).map((field) => quote(field.name));
  writer.line(`export function encode${named.name}(value: ${named.name}): JsonObject {`).indent((body) => {
    body.line("return {").indent((result) => {
      result.line(renamed.length === 0 ? "...value," : `...omit({ ...value }, [${renamed.join(", ")}]),`);
      touched.forEach((field) => result.line(encodedField(field, wired)));
    });
    body.line("};");
  });
  writer.line("}").line();
}

function emitUnion(writer: CodeWriter, named: NamedType, node: UnionType, wired: ReadonlySet<string>, secrets: ReadonlyMap<string, readonly string[]>): void {
  const key = propertyKey(node.discriminator);
  docComment(writer, [...memberDoc(named.doc, named.deprecated), `Unknown variants decode to { ${node.discriminator}: "${UNKNOWN_VARIANT}" } and keep the raw value.`]);
  writer.line(`export type ${named.name} =`).indent((body) => {
    node.variants.forEach((variant) => body.line(`| (${variant.type} & { readonly ${key}: ${quote(variant.tag)} })`));
    body.line(`| { readonly ${key}: "${UNKNOWN_VARIANT}"; readonly unknownTag: string; readonly raw: JsonObject };`);
  });
  writer.line();

  writer
    .line(`export function decode${named.name}(value: unknown, path = "$"): ${named.name} {`)
    .indent((body) => {
      body.line("const object = asObject(value, path);");
      body.line(`const tag = asString(object[${quote(node.discriminator)}], path + ${quote(`.${node.discriminator}`)});`);
      body
        .line("switch (tag) {")
        .indent((cases) => {
          node.variants.forEach((variant) => {
            // The spread drops the model's console.log hook, so a variant with secrets gets it again.
            const hidden = secrets.get(variant.type) ?? [];
            const value = `{ ...decode${variant.type}(object, path), ${key}: ${quote(variant.tag)} }`;
            cases.line(`case ${quote(variant.tag)}:`).indent((item) => item.line(hidden.length === 0 ? `return ${value};` : `return redactFields(${value}, [${hidden.join(", ")}]);`));
          });
          cases.line("default:").indent((item) => item.line(`return { ${key}: "${UNKNOWN_VARIANT}", unknownTag: tag, raw: object };`));
        })
        .line("}");
    })
    .line("}")
    .line();
  if (wired.has(named.name)) {
    writer.line(`export function encode${named.name}(value: ${named.name}): unknown {`).indent((body) => {
      body.line(`switch (value[${quote(node.discriminator)}]) {`).indent((cases) => {
        node.variants
          .filter((variant) => wired.has(variant.type))
          .forEach((variant) => cases.line(`case ${quote(variant.tag)}:`).indent((item) => item.line(`return { ...encode${variant.type}(value), ${key}: ${quote(variant.tag)} };`)));
        // Variants that are their JSON, and unknown variants, which encodeJson writes back as received.
        cases.line("default:").indent((item) => item.line("return value;"));
      });
      body.line("}");
    });
    writer.line("}").line();
  }
}

/** A decoder expression called on `value`: names directly, lambdas through parentheses. */
function decodeWith(decoder: string): string {
  return decoder.includes("=>") ? `(${decoder})(value, path)` : `${decoder}(value, path)`;
}

/** The fields a value of an object variant has in code (its own names, not the wire names): what encoding tells variants apart by. */
function codeRequired(ir: Ir, variant: TypeNode): readonly string[] {
  const named = variant.kind === "ref" ? ir.types.find((entry) => entry.name === variant.name)?.type : undefined;
  if (named?.kind === "object") return named.fields.filter((field) => !field.optional).map((field) => field.name);
  if (named?.kind === "union") return [named.discriminator];
  return [];
}

/**
 * type X = A | B | UnknownValue and decodeX, which reads a value by its JSON kind and an object by the required fields
 * of its object variants; a value no variant matches is an UnknownValue. encodeX when a variant has renamed fields.
 */
function emitOneOf(writer: CodeWriter, ir: Ir, named: NamedType, node: OneOfType, wired: ReadonlySet<string>): void {
  const kinds = node.variants.map((variant) => ({ variant, kind: kindOfVariant(ir, variant) }));
  const objects = objectVariants(ir, node);
  docComment(writer, [
    ...memberDoc(named.doc, named.deprecated),
    `Read by its JSON kind: ${kinds.map((entry) => entry.kind).join(", ")}; an object by the required fields of its variants.`,
    "A value no variant matches decodes to an UnknownValue that keeps it as received.",
  ]);
  writer.line(`export type ${named.name} = ${[...node.variants.map((variant) => tsType(variant)), "UnknownValue"].join(" | ")};`).line();
  writer.line(`export function decode${named.name}(value: unknown, path = "$"): ${named.name} {`).indent((body) => {
    body.line("switch (jsonKind(value)) {").indent((cases) => {
      kinds
        .filter(({ kind }) => kind !== "object")
        .forEach(({ variant, kind }) => cases.line(`case ${quote(kind)}:`).indent((item) => item.line(`return ${decodeWith(decoderExpr(variant, `types.${named.name}`))};`)));
      if (objects.length > 0) {
        cases.line('case "object":').indent((item) => {
          item.line("const object = value as JsonObject;");
          objects.forEach(({ variant, required }) => {
            const check = required.length === 0 ? "true" : `hasKeys(object, [${required.map(quote).join(", ")}])`;
            item.line(`if (${check}) return ${decodeWith(decoderExpr(variant, `types.${named.name}`))};`);
          });
          item.line("return new UnknownValue(value);");
        });
      }
      cases.line('case "null":').indent((item) => item.line(`throw oneOfMismatch(path, [${kinds.map((entry) => quote(entry.kind)).join(", ")}], value);`));
      cases.line("default:").indent((item) => item.line("return new UnknownValue(value);"));
    });
    body.line("}");
  });
  writer.line("}").line();
  if (!wired.has(named.name)) return;
  writer.line(`export function encode${named.name}(value: ${named.name}): unknown {`).indent((body) => {
    body.line("if (value instanceof UnknownValue) return value;");
    body.line("switch (jsonKind(value)) {").indent((cases) => {
      kinds
        .filter(({ kind }) => kind !== "object")
        .forEach(({ variant, kind }) => {
          const encode = encoderFn(variant, wired);
          if (encode !== undefined) cases.line(`case ${quote(kind)}:`).indent((item) => item.line(`return (${encode})(value as ${tsType(variant)});`));
        });
      const encoded = objects.filter(({ variant }) => encoderFn(variant, wired) !== undefined);
      if (encoded.length > 0) {
        cases.line('case "object":').indent((item) => {
          item.line("const object = value as JsonObject;");
          objects.forEach(({ variant }) => {
            const encode = encoderFn(variant, wired);
            if (encode === undefined) return;
            const required = codeRequired(ir, variant);
            const check = required.length === 0 ? "true" : `hasKeys(object, [${required.map(quote).join(", ")}])`;
            item.line(`if (${check}) return (${encode})(value as ${tsType(variant)});`);
          });
          item.line("return value;");
        });
      }
      cases.line("default:").indent((item) => item.line("return value;"));
    });
    body.line("}");
  });
  writer.line("}").line();
}

export function emitModels(ir: Ir, header: string): string {
  const body = createCodeWriter();
  if (ir.types.some((named) => named.name === "UnknownValue")) throw new Error("types.UnknownValue: the name is taken by the SDK's class for oneOf values no variant matches");
  const wired = wireTypes(ir);
  const secrets = new Map(ir.types.flatMap((named) => (named.type.kind === "object" ? [[named.name, named.type.fields.filter((field) => holdsSecret(field.type)).map((field) => quote(field.name))] as const] : [])));
  for (const named of ir.types) {
    if (named.type.kind === "object") emitObject(body, named, named.type, wired);
    else if (named.type.kind === "union") emitUnion(body, named, named.type, wired, secrets);
    else if (named.type.kind === "oneOf") emitOneOf(body, ir, named, named.type, wired);
    else throw new Error(`types.${named.name}: only model(), union() and oneOf() can be named`);
  }
  const text = body.toString();

  const writer = createCodeWriter().line(header).line();
  importLine(writer, "./runtime/models.ts", usedNames(text, MODEL_HELPERS), usedNames(text, ["JsonObject"]));
  writer.line();
  text.split("\n").forEach((line) => writer.line(line));
  if (text === "") writer.line("export {};");
  return writer.toString();
}
