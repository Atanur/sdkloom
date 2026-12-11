// <module>/models.py and <module>/errors.py.

import { createCodeWriter, type CodeWriter } from "@sdkloom/codegen";
import { holdsSecret, kindOfVariant, objectVariants, variantLabel, wireName, type Ir, type NamedType, type ObjectType, type OneOfType, type UnionType } from "@sdkloom/ir";
import { decoder, docstring, encoder, oneOfEncodes, pyType, snake, str } from "./names.ts";
import { assign, classLine, def, PY3, preamble, typingImport, type PythonStyle } from "./style.ts";

const HELPERS = ["UNSET", "as_boolean", "as_bytes", "as_date", "as_datetime", "as_decimal", "as_enum", "as_integer", "as_list", "as_map", "as_number", "as_object", "as_string", "as_unknown", "as_unknown_field", "as_uuid", "encode_bytes", "field", "json_kind", "one_of_mismatch", "ordered_dict", "with_tag"];

export const python = (): CodeWriter => createCodeWriter({ indent: "    " });

const RESERVED = new Set(["extra_fields", "to_json", "from_json"]);

/** The class line and fields: a frozen dataclass on Python 3, a Record (the kit's dataclass stand-in) on 2.7. */
function emitFields(body: CodeWriter, style: PythonStyle, ordered: readonly ObjectType["fields"][number][]): void {
  const secrets = ordered.filter((item) => holdsSecret(item.type));
  if (style.py27) {
    body.line(`_fields = (${[...ordered.map((item) => str(snake(item.name))), str("extra_fields")].join(", ")},)`);
    body.line(`_defaults = {${[...ordered.filter((item) => item.optional).map((item) => `${str(snake(item.name))}: UNSET`), `${str("extra_fields")}: factory(dict)`].join(", ")}}`);
    body.line(`_hidden = (${str("extra_fields")},)`);
    // Secret fields show as [REDACTED] in repr (Record reads _secret).
    if (secrets.length > 0) body.line(`_secret = (${secrets.map((item) => `${str(snake(item.name))},`).join(" ")})`);
    body.line();
    return;
  }
  ordered.forEach((item) => {
    // Optional[...], not `X | None`: that is a TypeError at runtime on Python 3.8 and 3.9 wherever annotations are evaluated.
    const type = item.nullable ? `Optional[${pyType(item.type)}]` : pyType(item.type);
    body.line(`${snake(item.name)}: "${type}"${item.optional ? " = UNSET" : ""}`);
  });
  body.line("extra_fields: Dict[str, Any] = _field(default_factory=dict, repr=False, compare=False)").line();
  if (secrets.length === 0) return;
  // A class that defines __repr__ keeps it: dataclass(repr=True) does not replace it.
  const names = ordered.map((item) => str(snake(item.name))).join(", ");
  const hidden = secrets.map((item) => str(snake(item.name))).join(", ");
  body.line(def(style, "__repr__", [["self"]], "str")).indent((fn) => fn.line(`return redacted_repr(self, (${names},), (${hidden},))`));
  body.line();
}

/** A field's decoder: a plain unknown field refuses null (a nullable one never gets there), as every other field does. */
function fieldDecoder(ir: Ir, type: ObjectType["fields"][number]["type"], path: string): string {
  return type.kind === "primitive" && type.name === "unknown" ? "as_unknown_field" : decoder(ir, type, path);
}

function emitObject(writer: CodeWriter, ir: Ir, named: NamedType, node: ObjectType, style: PythonStyle): void {
  node.fields.forEach((item) => {
    if (RESERVED.has(snake(item.name))) throw new Error(`types.${named.name}.${item.name}: the Python name ${snake(item.name)} is reserved for model methods; rename the field`);
  });
  const ordered = [...node.fields.filter((item) => !item.optional), ...node.fields.filter((item) => item.optional)];
  const keys = `_${snake(named.name).toUpperCase()}_KEYS`;
  if (!style.py27) writer.line("@dataclass(frozen=True)");
  writer.line(classLine(style, named.name, style.py27 ? "Record" : undefined)).indent((body) => {
    docstring(body, [named.doc ?? named.name, ...(named.deprecated === undefined ? [] : ["", `Deprecated: ${named.deprecated}`])]);
    emitFields(body, style, ordered);

    body.line("@classmethod").line(def(style, "from_json", [["cls"], ["value", "Any"], ["path", "str", '"$"']], `"${named.name}"`)).indent((fn) => {
      fn.line("obj = as_object(value, path)");
      fn.line("return cls(").indent((args) => {
        node.fields.forEach((item) =>
          args.line(`${snake(item.name)}=field(obj, ${str(wireName(item))}, path, ${fieldDecoder(ir, item.type, `types.${named.name}.${item.name}`)}, optional=${item.optional ? "True" : "False"}, nullable=${item.nullable ? "True" : "False"}),`),
        );
        args.line(
          style.py27
            ? `extra_fields=ordered_dict((key, item) for key, item in obj.items() if key not in ${keys}),`
            : `extra_fields={key: item for key, item in obj.items() if key not in ${keys}},`,
        );
      });
      fn.line(")");
    });
    body.line();
    body.line(def(style, "to_json", [["self"]], "Dict[str, Any]")).indent((fn) => {
      fn.line(assign(style, "data", "Dict[str, Any]", style.py27 ? "ordered_dict(self.extra_fields)" : "dict(self.extra_fields)"));
      node.fields.forEach((item) => {
        const field = `self.${snake(item.name)}`;
        const encoded = encoder(ir, item.type, field);
        const value = encoded === field ? field : `None if ${field} is None else ${encoded}`;
        if (item.optional) fn.line(`if self.${snake(item.name)} is not UNSET:`).indent((branch) => branch.line(`data[${str(wireName(item))}] = ${value}`));
        else fn.line(`data[${str(wireName(item))}] = ${value}`);
      });
      fn.line("return data");
    });
  });
  writer.line().line().line(`${keys} = frozenset([${node.fields.map((item) => str(wireName(item))).join(", ")}])`).line().line();
}

function emitUnion(writer: CodeWriter, named: NamedType, node: UnionType, style: PythonStyle): void {
  const unknown = `Unknown${named.name}`;
  const fn = snake(named.name);
  if (!style.py27) writer.line("@dataclass(frozen=True)");
  writer.line(classLine(style, unknown, style.py27 ? "Record" : undefined)).indent((body) => {
    docstring(body, [`A ${named.name} variant this SDK version does not know yet; raw keeps the data.`]);
    if (style.py27) body.line(`_fields = (${str("tag")}, ${str("raw")})`).line();
    else body.line("tag: str").line("raw: Dict[str, Any]").line();
    body.line(def(style, "to_json", [["self"]], "Dict[str, Any]")).indent((method) => method.line(style.py27 ? "return ordered_dict(self.raw)" : "return dict(self.raw)"));
  });
  writer.line().line();
  // Python 2.7 has no typing.Union; the tuple of classes still works with isinstance().
  writer.line(
    style.py27
      ? `${named.name} = (${[...node.variants.map((variant) => variant.type), unknown].join(", ")})`
      : `${named.name} = Union[${[...node.variants.map((variant) => str(variant.type)), unknown].join(", ")}]`,
  );
  if (named.doc !== undefined) docstring(writer, [named.doc]);
  writer.line().line();
  writer.line(def(style, `decode_${fn}`, [["value", "Any"], ["path", "str", '"$"']], "Any")).indent((body) => {
    body.line("obj = as_object(value, path)");
    body.line(`tag = as_string(obj.get(${str(node.discriminator)}), path + ${str(`.${node.discriminator}`)})`);
    node.variants.forEach((variant) => body.line(`if tag == ${str(variant.tag)}:`).indent((branch) => branch.line(`return ${variant.type}.from_json(obj, path)`)));
    body.line(`return ${unknown}(tag, obj)`);
  });
  writer.line().line();
  writer.line(def(style, `encode_${fn}`, [["value", "Any"]], "Dict[str, Any]")).indent((body) => {
    docstring(body, [`The JSON form of a ${named.name}, including its "${node.discriminator}" tag; raw JSON passes through.`]);
    body.line("if isinstance(value, dict):").indent((branch) => branch.line("return value"));
    node.variants.forEach((variant) =>
      body.line(`if isinstance(value, ${variant.type}):`).indent((branch) => branch.line(`return with_tag(value.to_json(), ${str(node.discriminator)}, ${str(variant.tag)})`)),
    );
    body.line("return value.to_json()");
  });
  writer.line().line();
}

/** The class a oneOf variant is on Python 2.7, where isinstance takes a tuple of classes. */
function py27Class(node: OneOfType["variants"][number], kind: string): string {
  if (kind === "string") return "text_type";
  if (kind === "number") return "(int, float)";
  if (kind === "boolean") return "bool";
  if (kind === "array") return "list";
  return node.kind === "ref" ? node.name : "dict";
}

/** The classes an isinstance check accepts for a variant that is a model, or a union with its unknown variant. */
function objectClasses(ir: Ir, variant: OneOfType["variants"][number]): string | undefined {
  if (variant.kind !== "ref") return undefined;
  const found = ir.types.find((entry) => entry.name === variant.name)?.type;
  if (found?.kind === "object") return variant.name;
  if (found?.kind === "union") return `${found.variants.map((entry) => entry.type).join(", ")}, Unknown${variant.name}`;
  return undefined;
}

/** The Unknown class of a oneOf: the raw JSON of a value no variant matches, written back unchanged. */
function emitUnknownOneOf(writer: CodeWriter, ir: Ir, named: NamedType, node: OneOfType, style: PythonStyle): string {
  const unknown = `Unknown${named.name}`;
  if (node.variants.some((variant) => variantLabel(variant) === "Unknown") || ir.types.some((entry) => entry.name === unknown)) {
    throw new Error(`types.${named.name}: the name Unknown is taken by the variant a oneOf keeps for values it does not know; rename the variant or the type ${unknown}`);
  }
  if (!style.py27) writer.line("@dataclass(frozen=True)");
  writer.line(classLine(style, unknown, style.py27 ? "Record" : undefined)).indent((body) => {
    docstring(body, [`A ${named.name} value this SDK version does not know yet; raw keeps the JSON.`]);
    if (style.py27) body.line(`_fields = (${str("raw")},)`).line();
    else body.line("raw: Any").line();
    body.line(def(style, "to_json", [["self"]], "Any")).indent((method) => method.line("return self.raw"));
  });
  writer.line().line();
  return unknown;
}

/** X = Union[...] (a tuple of classes on 2.7), decode_x which reads a value by its JSON kind, and encode_x when a variant needs it. */
function emitOneOf(writer: CodeWriter, ir: Ir, named: NamedType, node: OneOfType, style: PythonStyle): void {
  const fn = snake(named.name);
  const unknown = emitUnknownOneOf(writer, ir, named, node, style);
  const kinds = node.variants.map((variant) => ({ variant, kind: kindOfVariant(ir, variant) }));
  writer.line(
    style.py27
      ? `${named.name} = (${[...kinds.map(({ variant, kind }) => py27Class(variant, kind)), unknown].join(", ")},)`
      : `${named.name} = Union[${[...node.variants.map(pyType), unknown].join(", ")}]`,
  );
  docstring(writer, [named.doc ?? `${named.name}: ${kinds.map((entry) => entry.kind).join(" or ")}`]);
  writer.line().line();
  const variants = objectVariants(ir, node);
  writer.line(def(style, `decode_${fn}`, [["value", "Any"], ["path", "str", '"$"']], "Any")).indent((body) => {
    body.line("kind = json_kind(value)");
    const read = (variant: OneOfType["variants"][number]): string => {
      const code = decoder(ir, variant, `types.${named.name}`);
      return `${code.startsWith("lambda") ? `(${code})` : code}(value, path)`;
    };
    kinds
      .filter(({ kind }) => kind !== "object")
      .forEach(({ variant, kind }) => body.line(`if kind == ${str(kind)}:`).indent((branch) => branch.line(`return ${read(variant)}`)));
    if (variants.length > 0) {
      body.line('if kind == "object":').indent((branch) => {
        variants.forEach(({ variant, required }) => {
          const check = required.length === 0 ? "True" : required.map((key) => `${str(key)} in value`).join(" and ");
          branch.line(`if ${check}:`).indent((hit) => hit.line(`return ${read(variant)}`));
        });
        branch.line(`return ${unknown}(value)`);
      });
    }
    body.line('if kind == "null":').indent((branch) => branch.line(`raise one_of_mismatch(path, (${kinds.map((entry) => str(entry.kind)).join(", ")},), value)`));
    body.line(`return ${unknown}(value)`);
  });
  writer.line().line();
  if (!oneOfEncodes(ir, named.name)) return;
  writer.line(def(style, `encode_${fn}`, [["value", "Any"]], "Any")).indent((body) => {
    docstring(body, [`The JSON form of a ${named.name}: unions inside it get their tags.`]);
    body.line("kind = json_kind(value)");
    kinds.forEach(({ variant, kind }) => {
      if (kind === "object") return;
      const encoded = encoder(ir, variant, "value");
      if (encoded !== "value") body.line(`if kind == ${str(kind)}:`).indent((branch) => branch.line(`return ${encoded}`));
    });
    // Object variants: a union's value gets its tag; a model (or the unknown value) is written by its to_json.
    kinds
      .filter(({ kind }) => kind === "object")
      .forEach(({ variant }) => {
        const encoded = encoder(ir, variant, "value");
        const classes = objectClasses(ir, variant);
        if (encoded !== "value" && classes !== undefined) body.line(`if isinstance(value, (${classes},)):`).indent((branch) => branch.line(`return ${encoded}`));
      });
    body.line("return value");
  });
  writer.line().line();
}

export function emitModels(ir: Ir, header: string, style: PythonStyle = PY3): string {
  const body = python();
  ir.types.filter((named) => named.type.kind === "object").forEach((named) => emitObject(body, ir, named, named.type as ObjectType, style));
  ir.types.filter((named) => named.type.kind === "union").forEach((named) => emitUnion(body, named, named.type as UnionType, style));
  ir.types.filter((named) => named.type.kind === "oneOf").forEach((named) => emitOneOf(body, ir, named, named.type as OneOfType, style));
  const text = body.toString();
  const used = HELPERS.filter((name) => new RegExp(`\\b${name}\\b`).test(text));
  const writer = preamble(python().line(header), style);
  if (!style.py27) writer.line("from dataclasses import dataclass, field as _field");
  writer.line("from decimal import Decimal  # noqa: F401");
  typingImport(writer, style, "Any, Dict, Iterable, List, Optional, Union").line();
  if (style.py27) writer.line(`from ._runtime.compat import Record, factory${/\btext_type\b/.test(text) ? ", text_type" : ""}`);
  else if (/\bredacted_repr\b/.test(text)) writer.line("from ._runtime.compat import redacted_repr");
  if (used.length > 0) writer.line(`from ._runtime.models import ${used.join(", ")}`);
  writer.line().line();
  text.split("\n").forEach((line) => writer.line(line));
  return writer.toString();
}

export function errorClass(name: string): string {
  return name.endsWith("Error") ? name : `${name}Error`;
}

export function emitErrors(ir: Ir, header: string, style: PythonStyle = PY3): string {
  const statuses = new Map<string, number[]>();
  ir.operations.forEach((operation) => operation.errors.forEach((error) => statuses.set(error.name, [...(statuses.get(error.name) ?? []), error.status])));
  const writer = preamble(python().line(header), style, false).line("from ._runtime.errors import ApiError  # noqa: F401").line().line();
  [...statuses.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .forEach(([name, codes]) => {
      writer.line(`class ${errorClass(name)}(ApiError):`).indent((body) => docstring(body, [`Raised for HTTP ${[...new Set(codes)].sort().join(", ")} (${name}).`]));
      writer.line().line();
    });
  return writer.toString();
}
