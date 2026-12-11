// Models.cs: a class per model with extra fields, FromJson and ToJson; per union an interface its variants implement, an
// Unknown class and a static class that reads and writes it by its tag.

import type { CodeWriter } from "@sdkloom/codegen";
import { holdsSecret, kindOfVariant, objectVariants, variantLabel, wireName, type Field, type Ir, type NamedType, type ObjectType, type OneOfType, type UnionType } from "@sdkloom/ir";
import { csharp, csType, decode, doc, encoder, fieldDecoder, fieldEncoder, fieldType, initializer, isValueType, pascal, qualifier, str, typeName, unionInterface } from "./names.ts";

/** Members every model has; a field with one of these names would clash. */
const RESERVED = new Set(["ExtraFields", "FromJson", "ToJson", "GetType", "GetHashCode", "Equals", "ToString", "MemberwiseClone"]);

function deprecation(item: { readonly deprecated?: string }): string[] {
  return item.deprecated === undefined ? [] : [`[Obsolete(${str(item.deprecated)})]`];
}

/** Types the model's own code names in expressions; a property with one of these names would hide it. */
const EXPRESSION_TYPES = new Set(["Json", "Decode", "Encode", "Array", "Dictionary", "Js", "Math", "Maybe"]);

/**
 * A property name: PascalCase; one equal to its class's name (C# forbids that) or to a type the class's code uses or to a member
 * every model has (Equals, ToJson...) gets "Value", e.g. a field "json" becomes JsonValue.
 */
export function propertyName(model: string, field: string): string {
  const name = pascal(field);
  return name === typeName(model) || EXPRESSION_TYPES.has(name) || RESERVED.has(name) ? `${name}Value` : name;
}

/** The unions a model is a variant of. */
function unionsOf(ir: Ir, model: string): string[] {
  return ir.types.filter((named) => named.type.kind === "union" && named.type.variants.some((variant) => variant.type === model)).map((named) => named.name);
}

/** One Redaction.Describe argument for a field: its value, or Redaction.Secret(value) when it holds a secret. */
export function describeArgument(item: Pick<Field, "type">, property: string): string {
  return `(${str(property)}, ${holdsSecret(item.type) ? `Redaction.Secret(${property})` : property})`;
}

/** The ToString of a class with secrets, so logging it, string interpolation and a debugger never show them. */
export function emitRedactedToString(body: CodeWriter, name: string, fields: readonly string[]): void {
  doc(body, ["Shows the fields with secrets replaced by [REDACTED]."]);
  body.line(`public override string ToString() => Redaction.Describe(${[str(name), ...fields].join(", ")});`);
}

function emitObject(writer: CodeWriter, ir: Ir, named: NamedType, node: ObjectType, q: (code: string) => string): void {
  const name = typeName(named.name);
  doc(writer, [named.doc ?? name, "", "Fields the server adds later are kept in ExtraFields and sent back unchanged."]);
  deprecation(named).forEach((line) => writer.line(line));
  const implemented = ["IToJson", ...unionsOf(ir, named.name).map(unionInterface)];
  writer.line(`public partial class ${name} : ${implemented.join(", ")}`).line("{").indent((body) => {
    node.fields.forEach((item) => {
      doc(body, item.doc === undefined ? [] : [item.doc]);
      deprecation(item).forEach((line) => body.line(line));
      body.line(`public ${fieldType(ir, item)} ${propertyName(named.name, item.name)} { get; set; }${initializer(ir, item)}`).line();
    });
    doc(body, ["Fields this SDK version does not know."]);
    body.line("public IReadOnlyList<KeyValuePair<string, Json>> ExtraFields { get; set; } = Array.Empty<KeyValuePair<string, Json>>();").line();
    doc(body, [`Reads a ${name} from JSON; path names it in errors, e.g. "$".`]);
    body.line(`public static ${name} FromJson(Json json, string path)`).line("{").indent((fn) => {
      fn.line("Decode.Object(json, path);");
      fn.line(`return new ${name}`).line("{").indent((fields) => {
        node.fields.forEach((item) => fields.line(`${propertyName(named.name, item.name)} = ${q(fieldDecoder(ir, item, `${named.name}.${item.name}`))},`));
        fields.line(`ExtraFields = Decode.Extra(json${node.fields.map((item) => `, ${str(wireName(item))}`).join("")}),`);
      });
      fn.line("};");
    });
    body.line("}").line();
    doc(body, ["The JSON form; absent optional fields are left out."]);
    // Properties may be named like a model or union, so generated types are named with global:: in expressions.
    const fields = node.fields.map((item) => `(${str(wireName(item))}, ${q(fieldEncoder(ir, item, "\u0000")).replaceAll("\u0000", propertyName(named.name, item.name))})`);
    body.line(`public Json ToJson() => Encode.Object(ExtraFields${fields.map((field) => `, ${field}`).join("")});`);
    if (node.fields.some((item) => holdsSecret(item.type))) {
      body.line();
      emitRedactedToString(body, name, node.fields.map((item) => describeArgument(item, propertyName(named.name, item.name))));
    }
  });
  writer.line("}").line();
}

function emitUnion(writer: CodeWriter, named: NamedType, node: UnionType): void {
  const name = typeName(named.name);
  const marker = unionInterface(named.name);
  const unknown = `Unknown${name}`;
  doc(writer, [named.doc ?? name, "", `One of: ${node.variants.map((variant) => typeName(variant.type)).join(", ")}, or ${unknown} for a variant this SDK version does not know. Match with a switch that has a default case: later versions may add variants.`]);
  deprecation(named).forEach((line) => writer.line(line));
  writer.line(`public interface ${marker}`).line("{").line("}").line();

  doc(writer, [`A ${name} variant this SDK version does not know, kept as it came.`]);
  writer.line(`public partial class ${unknown} : ${marker}`).line("{").indent((body) => {
    body.line(`public ${unknown}(string tag, Json raw)`).line("{").indent((fn) => fn.line("Tag = tag;").line("Raw = raw;")).line("}").line();
    doc(body, [`The ${str(node.discriminator)} value.`]);
    body.line("public string Tag { get; }").line();
    body.line("public Json Raw { get; }");
  });
  writer.line("}").line();

  doc(writer, [`Reads and writes ${marker} values by their ${str(node.discriminator)} tag.`]);
  writer.line(`public static class ${name}`).line("{").indent((body) => {
    body.line(`public static ${marker} FromJson(Json json, string path)`).line("{").indent((fn) => {
      fn.line("Decode.Object(json, path);");
      fn.line(`var tag = Decode.String(json.Get(${str(node.discriminator)}) ?? Json.Null, path + ${str(`.${node.discriminator}`)});`);
      fn.line("switch (tag)").line("{").indent((arms) => {
        node.variants.forEach((variant) => arms.line(`case ${str(variant.tag)}:`).indent((arm) => arm.line(`return ${typeName(variant.type)}.FromJson(json, path);`)));
        arms.line("default:").indent((arm) => arm.line(`return new ${unknown}(tag, json);`));
      });
      fn.line("}");
    });
    body.line("}").line();
    doc(body, [`The JSON form, with the ${str(node.discriminator)} tag.`]);
    body.line(`public static Json ToJson(${marker} value)`).line("{").indent((fn) => {
      fn.line("switch (value)").line("{").indent((arms) => {
        node.variants.forEach((variant) => arms.line(`case ${typeName(variant.type)} variant:`).indent((arm) => arm.line(`return variant.ToJson().With(${str(node.discriminator)}, ${str(variant.tag)});`)));
        arms.line(`case ${unknown} other:`).indent((arm) => arm.line("return other.Raw;"));
        arms.line("default:").indent((arm) => arm.line(`throw new ArgumentException("not a ${name} variant: " + value, nameof(value));`));
      });
      fn.line("}");
    });
    body.line("}");
  });
  writer.line("}").line();
}

const JSON_KIND: Readonly<Record<string, string>> = { string: "String", number: "Number", boolean: "Bool", array: "Array", object: "Object" };

/** Members the oneOf class has besides its variants'; a variant that maps to one would clash. */
const ONE_OF_MEMBERS = ["Unknown", "UnknownValue", "IsUnknown", "FromUnknown", "FromJson", "ToJson"];

/** A oneOf: a sealed class holding one variant (or an Unknown value), with From<Variant> factories, nullable properties and IsX members. */
function emitOneOf(writer: CodeWriter, ir: Ir, named: NamedType, node: OneOfType, q: (code: string) => string): void {
  const name = typeName(named.name);
  const variants = node.variants.map((variant) => {
    const label = variantLabel(variant);
    const type = q(csType(ir, variant));
    const value = isValueType(variant);
    return { label, kind: kindOfVariant(ir, variant), type, plain: csType(ir, variant), value, property: propertyName(named.name, label), node: variant };
  });
  variants.forEach((variant) => {
    const clash = [variant.property, `From${variant.label}`, `Is${variant.label}`].find((member) => ONE_OF_MEMBERS.includes(member));
    if (clash !== undefined) throw new Error(`types.${named.name}: the variant ${variant.label} would clash with the member ${clash} of the C# oneOf class; rename the variant type`);
  });
  const lower = (text: string): string => `${text.charAt(0).toLowerCase()}${text.slice(1)}`;
  doc(writer, [named.doc ?? name, "", `One of: ${variants.map((variant) => `${variant.label} (a JSON ${variant.kind})`).join(", ")}, or Unknown for a value of no known variant. Create one with ${variants.map((variant) => `From${variant.label}`).join(" or ")}; the property of the variant it holds is not null.`]);
  deprecation(named).forEach((line) => writer.line(line));
  writer.line(`public partial class ${name} : IToJson`).line("{").indent((body) => {
    const parameters = [...variants.map((variant) => `${variant.type}? ${lower(variant.property)}Value`), "Unknown? unknownValue"];
    body.line(`private ${name}(${parameters.join(", ")})`).line("{").indent((fn) => {
      variants.forEach((variant) => fn.line(`${variant.property} = ${lower(variant.property)}Value;`));
      fn.line("UnknownValue = unknownValue;");
    });
    body.line("}").line();
    doc(body, ["A value no variant of this oneOf matches, kept as it came and sent back unchanged."]);
    body.line("public sealed class Unknown").line("{").indent((inner) => {
      inner.line("public Unknown(Json raw)").line("{").indent((fn) => fn.line("Raw = raw;")).line("}").line();
      doc(inner, ["The JSON value as received."]);
      inner.line("public Json Raw { get; }");
    });
    body.line("}").line();
    variants.forEach((variant) => {
      doc(body, [`The ${variant.plain} when this holds one; null otherwise.`]);
      body.line(`public ${variant.type}? ${variant.property} { get; }`).line();
      doc(body, [`True when this holds a ${variant.plain}.`]);
      body.line(`public bool Is${variant.label} => ${variant.property} != null;`).line();
    });
    doc(body, ["The Unknown value when this holds one; null otherwise."]);
    body.line("public Unknown? UnknownValue { get; }").line();
    doc(body, ["True when this holds an Unknown value."]);
    body.line("public bool IsUnknown => UnknownValue != null;").line();
    variants.forEach((variant) => {
      const others = [...variants.map((other) => (other === variant ? "value" : "null")), "null"].join(", ");
      doc(body, [`A ${name} holding a ${variant.plain}.`]);
      body.line(`public static ${name} From${variant.label}(${variant.type} value) => new ${name}(${others});`).line();
    });
    doc(body, [`A ${name} holding a raw JSON value.`]);
    body.line(`public static ${name} FromUnknown(Json raw) => new ${name}(${[...variants.map(() => "null"), "new Unknown(raw)"].join(", ")});`).line();
    doc(body, [`Reads a ${name} by the JSON kind of the value; path names it in errors, e.g. "$". A value of no known variant is kept as Unknown.`]);
    body.line(`public static ${name} FromJson(Json json, string path)`).line("{").indent((fn) => {
      fn.line("switch (json.Kind)").line("{").indent((arms) => {
        variants.filter((variant) => variant.kind !== "object").forEach((variant) => arms.line(`case JsonKind.${JSON_KIND[variant.kind]}:`).indent((arm) => arm.line(`return From${variant.label}(${q(decode(ir, variant.node, `types.${named.name}`, "json", "path"))});`)));
        const objects = objectVariants(ir, node);
        if (objects.length > 0) {
          arms.line("case JsonKind.Object:").indent((arm) => {
            objects.forEach((entry) => {
              const variant = variants.find((candidate) => candidate.node === entry.variant);
              if (variant === undefined) throw new Error(`types.${named.name}: an object variant is not a variant`);
              const present = entry.required.map((field) => `json.Get(${str(field)}) != null`);
              const call = `return From${variant.label}(${q(decode(ir, variant.node, `types.${named.name}`, "json", "path"))});`;
              if (present.length === 0) arm.line(call);
              else arm.line(`if (${present.join(" && ")})`).line("{").indent((branch) => branch.line(call)).line("}").line();
            });
            arm.line("return FromUnknown(json);");
          });
        }
        arms.line("case JsonKind.Null:").indent((arm) => arm.line(`throw Decode.OneOfMismatch(path, new[] { ${[...new Set(variants.map((variant) => variant.kind))].map((kind) => str(kind)).join(", ")} }, json);`));
        arms.line("default:").indent((arm) => arm.line("return FromUnknown(json);"));
      });
      fn.line("}");
    });
    body.line("}").line();
    doc(body, ["The JSON form of the value held."]);
    body.line("public Json ToJson()").line("{").indent((fn) => {
      variants.forEach((variant) => fn.line(`if (${variant.property} != null)`).line("{").indent((branch) => branch.line(`return ${q(encoder(ir, variant.node, "\u0000")).replaceAll("\u0000", variant.value ? `${variant.property}.Value` : variant.property)};`)).line("}").line());
      fn.line("if (UnknownValue != null)").line("{").indent((branch) => branch.line("return UnknownValue.Raw;")).line("}").line();
      fn.line('throw new InvalidOperationException("a oneOf holds one variant");');
    });
    body.line("}");
  });
  writer.line("}").line();
}

export function emitModels(ir: Ir, header: string, namespace: string): string {
  const writer = csharp().line(header).line("#pragma warning disable CS0618 // models refer to their own deprecated members").line();
  writer.line("using System;").line("using System.Collections.Generic;").line(`using ${namespace}.Runtime;`).line();
  writer.line(`namespace ${namespace}`).line("{").indent((body) => {
    const q = qualifier(ir, namespace);
    ir.types.filter((named) => named.type.kind === "object").forEach((named) => emitObject(body, ir, named, named.type as ObjectType, q));
    ir.types.filter((named) => named.type.kind === "union").forEach((named) => emitUnion(body, named, named.type as UnionType));
    ir.types.filter((named) => named.type.kind === "oneOf").forEach((named) => emitOneOf(body, ir, named, named.type as OneOfType, q));
  });
  writer.line("}");
  return writer.toString().replace(/\n\n(\s*)}\n/g, "\n$1}\n");
}
