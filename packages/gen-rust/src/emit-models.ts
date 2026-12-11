// src/models.rs: structs with extra fields, decoders and ToJson; unions as enums with an Unknown variant.

import type { CodeWriter } from "@sdkloom/codegen";
import { holdsSecret, kindOfVariant, objectVariants, variantLabel, wireName, type Field, type Ir, type NamedType, type ObjectType, type OneOfType, type UnionType } from "@sdkloom/ir";
import { decoder, doc, modelFieldDecoder, modelFieldType, pascal, rust, rustType, snake, str, typeName } from "./names.ts";

const RESERVED = new Set(["extra_fields"]);

function deprecation(item: { readonly deprecated?: string }): string[] {
  return item.deprecated === undefined ? [] : [`#[deprecated(note = ${str(item.deprecated)})]`];
}

/** One `.field(..)` call of a Debug impl: the value, or Redacted for a secret (Some(Redacted) when the field may be absent). */
export function debugField(item: Pick<Field, "name" | "type" | "optional" | "nullable">, receiver: string): string {
  const name = snake(item.name);
  if (!holdsSecret(item.type)) return `f.field(${str(name)}, &${receiver}.${name});`;
  const shown = item.optional || item.nullable ? `&${receiver}.${name}.as_ref().map(|_| Redacted)` : "&Redacted";
  return `f.field(${str(name)}, ${shown});`;
}

/** impl fmt::Debug that writes the given `f.field(..)` statements on a debug_struct. */
export function emitRedactedDebug(writer: CodeWriter, name: string, statements: readonly string[]): void {
  writer.line(`impl std::fmt::Debug for ${name} {`).indent((body) => {
    body.line("fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {").indent((fn) => {
      fn.line(`let mut f = formatter.debug_struct(${str(name)});`);
      statements.forEach((statement) => fn.line(statement));
      fn.line("f.finish()");
    });
    body.line("}");
  });
  writer.line("}").line();
}

function emitObject(writer: CodeWriter, ir: Ir, named: NamedType, node: ObjectType): void {
  const name = typeName(named.name);
  node.fields.forEach((item) => {
    if (RESERVED.has(snake(item.name))) throw new Error(`types.${named.name}.${item.name}: the Rust name ${snake(item.name)} is reserved; rename the field`);
  });
  doc(writer, [named.doc ?? name, "", "Fields the server adds later are kept in extra_fields and sent back unchanged."]);
  deprecation(named).forEach((line) => writer.line(line));
  // A model with secrets writes its own Debug, which shows them as [REDACTED]; the derive would print them.
  const secrets = node.fields.some((item) => holdsSecret(item.type));
  writer.line(secrets ? "#[derive(Clone, PartialEq)]" : "#[derive(Clone, Debug, PartialEq)]");
  writer.line(`pub struct ${name} {`).indent((body) => {
    node.fields.forEach((item) => {
      doc(body, item.doc === undefined ? [] : [item.doc]);
      deprecation(item).forEach((line) => body.line(line));
      body.line(`pub ${snake(item.name)}: ${modelFieldType(ir, named.name, item)},`);
    });
    doc(body, ["Fields this SDK version does not know."]);
    body.line("pub extra_fields: Vec<(String, Json)>,");
  });
  writer.line("}").line();

  if (secrets) emitRedactedDebug(writer, name, [...node.fields.map((item) => debugField(item, "self")), 'f.field("extra_fields", &self.extra_fields);']);

  writer.line("#[allow(deprecated)]").line(`impl ${name} {`).indent((body) => {
    doc(body, [`Reads a ${name} from JSON; path names it in errors, e.g. "$".`]);
    body.line(`pub fn from_json(value: &Json, path: &str) -> Result<${name}, DecodeError> {`).indent((fn) => {
      fn.line("as_object(value, path)?;");
      fn.line(`Ok(${name} {`).indent((fields) => {
        node.fields.forEach((item) => {
          const read = item.optional ? "optional" : "required";
          fields.line(`${snake(item.name)}: ${read}(value, ${str(wireName(item))}, path, ${modelFieldDecoder(ir, named.name, item, `types.${named.name}.${item.name}`)})?,`);
        });
        fields.line(`extra_fields: extra(value, &[${node.fields.map((item) => str(wireName(item))).join(", ")}]),`);
      });
      fn.line("})");
    });
    body.line("}");
  });
  writer.line("}").line();

  writer.line("#[allow(deprecated)]").line(`impl ToJson for ${name} {`).indent((body) => {
    body.line("fn to_json(&self) -> Json {").indent((fn) => {
      fn.line("let mut data = Json::Object(self.extra_fields.clone());");
      node.fields.forEach((item) => {
        const field = `self.${snake(item.name)}`;
        if (item.optional) fn.line(`if let Some(value) = &${field} {`).indent((branch) => branch.line(`data.set(${str(wireName(item))}, value.to_json());`)).line("}");
        else fn.line(`data.set(${str(wireName(item))}, ${field}.to_json());`);
      });
      fn.line("data");
    });
    body.line("}");
  });
  writer.line("}").line();
}

function emitUnion(writer: CodeWriter, named: NamedType, node: UnionType): void {
  const name = typeName(named.name);
  doc(writer, [named.doc ?? name, "", `Selected by its ${str(node.discriminator)} field; Unknown keeps a variant this SDK version does not know.`, "Non-exhaustive: later versions may add variants, so a match needs a wildcard arm."]);
  deprecation(named).forEach((line) => writer.line(line));
  writer.line("#[derive(Clone, Debug, PartialEq)]").line("#[non_exhaustive]");
  writer.line(`pub enum ${name} {`).indent((body) => {
    node.variants.forEach((variant) => body.line(`${pascal(variant.type)}(${typeName(variant.type)}),`));
    body.line("Unknown { tag: String, raw: Json },");
  });
  writer.line("}").line();

  writer.line(`impl ${name} {`).indent((body) => {
    doc(body, [`Reads a ${name} by its tag.`]);
    body.line(`pub fn from_json(value: &Json, path: &str) -> Result<${name}, DecodeError> {`).indent((fn) => {
      fn.line("as_object(value, path)?;");
      fn.line(`let tag = as_string(value.get(${str(node.discriminator)}).unwrap_or(&Json::Null), &format!("{}.{}", path, ${str(node.discriminator)}))?;`);
      fn.line("match tag.as_str() {").indent((arms) => {
        node.variants.forEach((variant) => arms.line(`${str(variant.tag)} => Ok(${name}::${pascal(variant.type)}(${typeName(variant.type)}::from_json(value, path)?)),`));
        arms.line(`_ => Ok(${name}::Unknown { tag, raw: value.clone() }),`);
      });
      fn.line("}");
    });
    body.line("}");
  });
  writer.line("}").line();

  writer.line(`impl ToJson for ${name} {`).indent((body) => {
    doc(body, [`The JSON form, with the ${str(node.discriminator)} tag.`]);
    body.line("fn to_json(&self) -> Json {").indent((fn) => {
      fn.line("match self {").indent((arms) => {
        node.variants.forEach((variant) => {
          arms.line(`${name}::${pascal(variant.type)}(value) => {`).indent((arm) => {
            arm.line("let mut data = value.to_json();");
            arm.line(`data.set(${str(node.discriminator)}, Json::str(${str(variant.tag)}));`);
            arm.line("data");
          });
          arms.line("}");
        });
        arms.line(`${name}::Unknown { raw, .. } => raw.clone(),`);
      });
      fn.line("}");
    });
    body.line("}");
  });
  writer.line("}").line();
}

/** A oneOf: an enum with a variant per JSON kind, read by the kind of the value; Unknown keeps a value no variant matches. */
function emitOneOf(writer: CodeWriter, ir: Ir, named: NamedType, node: OneOfType): void {
  const name = typeName(named.name);
  const variants = node.variants.map((variant) => ({ node: variant, variant: pascal(variantLabel(variant)), kind: kindOfVariant(ir, variant), type: rustType(variant), read: decoder(ir, variant, `types.${named.name}`) }));
  if (variants.some((entry) => entry.variant === "Unknown")) throw new Error(`types.${named.name}: a oneOf variant is called Unknown, the name of the variant that holds a value no other variant matches; rename the type`);
  doc(writer, [named.doc ?? name, "", `One of: ${variants.map((entry) => `${entry.variant} (a JSON ${entry.kind})`).join(", ")}; read by the JSON kind of the value.`, "Unknown keeps a value no variant matches and writes it back unchanged."]);
  deprecation(named).forEach((line) => writer.line(line));
  // A oneOf can gain a variant in a later API version; non_exhaustive makes that a minor change for users who match on it.
  writer.line("#[derive(Clone, Debug, PartialEq)]").line("#[non_exhaustive]");
  writer.line(`pub enum ${name} {`).indent((body) => {
    variants.forEach((entry) => body.line(`${entry.variant}(${entry.type}),`));
    body.line("Unknown(Json),");
  });
  writer.line("}").line();

  const objects = objectVariants(ir, node);
  writer.line(`impl ${name} {`).indent((body) => {
    doc(body, [`Reads a ${name} by the JSON kind of the value; path names it in errors, e.g. "$".`]);
    body.line(`pub fn from_json(value: &Json, path: &str) -> Result<${name}, DecodeError> {`).indent((fn) => {
      fn.line("match json_kind(value) {").indent((arms) => {
        variants
          .filter((entry) => entry.kind !== "object")
          .forEach((entry) => arms.line(`${str(entry.kind)} => Ok(${name}::${entry.variant}((${entry.read})(value, path)?)),`));
        if (objects.length > 0) {
          arms.line('"object" => {').indent((object) => {
            // The first object variant that has all its required fields reads the object.
            objects.forEach((entry) => {
              const variant = variants.find((candidate) => candidate.node === entry.variant);
              if (variant === undefined) throw new Error(`types.${named.name}: an object variant is missing`);
              object.line(`if has_fields(value, &[${entry.required.map(str).join(", ")}]) {`).indent((branch) => branch.line(`return Ok(${name}::${variant.variant}((${variant.read})(value, path)?));`)).line("}");
            });
            object.line(`Ok(${name}::Unknown(value.clone()))`);
          });
          arms.line("}");
        }
        arms.line(`"null" => Err(one_of_mismatch(path, &[${[...new Set(variants.map((entry) => entry.kind))].map(str).join(", ")}], value)),`);
        arms.line(`_ => Ok(${name}::Unknown(value.clone())),`);
      });
      fn.line("}");
    });
    body.line("}");
  });
  writer.line("}").line();

  writer.line(`impl ToJson for ${name} {`).indent((body) => {
    body.line("fn to_json(&self) -> Json {").indent((fn) => {
      fn.line("match self {").indent((arms) => {
        variants.forEach((entry) => arms.line(`${name}::${entry.variant}(value) => value.to_json(),`));
        arms.line(`${name}::Unknown(raw) => raw.clone(),`);
      });
      fn.line("}");
    });
    body.line("}");
  });
  writer.line("}").line();
}

export function emitModels(ir: Ir, header: string): string {
  const writer = rust().line(header).line("#![allow(unused_imports)]").line();
  writer.line("use crate::runtime::models::*;").line("use crate::runtime::{DecodeError, Json, Redacted};").line("use std::collections::BTreeMap;").line();
  ir.types.filter((named) => named.type.kind === "object").forEach((named) => emitObject(writer, ir, named, named.type as ObjectType));
  ir.types.filter((named) => named.type.kind === "union").forEach((named) => emitUnion(writer, named, named.type as UnionType));
  ir.types.filter((named) => named.type.kind === "oneOf").forEach((named) => emitOneOf(writer, ir, named, named.type as OneOfType));
  return writer.toString();
}
