// src/models.ts: one interface and one forward-compatible decoder per named type.

import { createCodeWriter, type CodeWriter } from "@sdkloom/codegen";
import type { Ir, NamedType, ObjectType, UnionType } from "@sdkloom/ir";
import { docComment, importLine, memberDoc, propertyKey, quote, usedNames } from "./naming.ts";
import { decoderExpr, tsType, UNKNOWN_VARIANT } from "./types.ts";

export const MODEL_HELPERS = ["asArray", "asBoolean", "asDecimal", "asEnum", "asInteger", "asMap", "asNumber", "asObject", "asString", "field", "omit"];

function emitObject(writer: CodeWriter, named: NamedType, node: ObjectType): void {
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
        const decoder = decoderExpr(field.type, `types.${named.name}.${field.name}`);
        const flags = `{ optional: ${field.optional}, nullable: ${field.nullable} }`;
        body.line(`const f${index} = field(object, ${quote(field.name)}, path, ${decoder}, ${flags}) as ${named.name}[${quote(field.name)}];`);
      });
      body
        .line("return {")
        .indent((result) => {
          // Unknown fields come back through the spread; optional fields that cannot be null are left out of it, so a
          // null the decoder read as absent does not return.
          const absentWhenNull = node.fields.filter((field) => field.optional && !field.nullable).map((field) => quote(field.name));
          result.line(absentWhenNull.length === 0 ? "...object," : `...(omit(object, [${absentWhenNull.join(", ")}])),`);
          node.fields.forEach((field, index) => {
            const key = propertyKey(field.name);
            result.line(field.optional ? `...(f${index} === undefined ? {} : { ${key}: f${index} }),` : `${key}: f${index},`);
          });
        })
        .line("};");
    })
    .line("}")
    .line();
}

function emitUnion(writer: CodeWriter, named: NamedType, node: UnionType): void {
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
          node.variants.forEach((variant) =>
            cases.line(`case ${quote(variant.tag)}:`).indent((item) => item.line(`return { ...decode${variant.type}(object, path), ${key}: ${quote(variant.tag)} };`)),
          );
          cases.line("default:").indent((item) => item.line(`return { ${key}: "${UNKNOWN_VARIANT}", unknownTag: tag, raw: object };`));
        })
        .line("}");
    })
    .line("}")
    .line();
}

export function emitModels(ir: Ir, header: string): string {
  const body = createCodeWriter();
  for (const named of ir.types) {
    if (named.type.kind === "object") emitObject(body, named, named.type);
    else if (named.type.kind === "union") emitUnion(body, named, named.type);
    else throw new Error(`types.${named.name}: only model() and union() can be named`);
  }
  const text = body.toString();

  const writer = createCodeWriter().line(header).line();
  importLine(writer, "./runtime/models.ts", usedNames(text, MODEL_HELPERS), usedNames(text, ["JsonObject"]));
  writer.line();
  text.split("\n").forEach((line) => writer.line(line));
  if (text === "") writer.line("export {};");
  return writer.toString();
}
