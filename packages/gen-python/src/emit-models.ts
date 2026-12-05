// <module>/models.py and <module>/errors.py.

import { createCodeWriter, type CodeWriter } from "@sdkloom/codegen";
import type { Ir, NamedType, ObjectType, UnionType } from "@sdkloom/ir";
import { decoder, docstring, encoder, pyType, snake, str } from "./names.ts";

const HELPERS = ["UNSET", "as_boolean", "as_decimal", "as_enum", "as_integer", "as_list", "as_map", "as_number", "as_object", "as_string", "field"];

export const python = (): CodeWriter => createCodeWriter({ indent: "    " });

const RESERVED = new Set(["extra_fields", "to_json", "from_json"]);

function emitObject(writer: CodeWriter, ir: Ir, named: NamedType, node: ObjectType): void {
  node.fields.forEach((item) => {
    if (RESERVED.has(snake(item.name))) throw new Error(`types.${named.name}.${item.name}: the Python name ${snake(item.name)} is reserved for model methods; rename the field`);
  });
  const ordered = [...node.fields.filter((item) => !item.optional), ...node.fields.filter((item) => item.optional)];
  const keys = `_${snake(named.name).toUpperCase()}_KEYS`;
  writer.line("@dataclass(frozen=True)").line(`class ${named.name}:`).indent((body) => {
    docstring(body, [named.doc ?? named.name, ...(named.deprecated === undefined ? [] : ["", `Deprecated: ${named.deprecated}`])]);
    ordered.forEach((item) => {
      const type = `${pyType(item.type)}${item.nullable ? " | None" : ""}`;
      body.line(`${snake(item.name)}: "${type}"${item.optional ? " = UNSET" : ""}`);
    });
    body.line("extra_fields: Dict[str, Any] = _field(default_factory=dict, repr=False, compare=False)").line();

    body.line("@classmethod").line(`def from_json(cls, value: Any, path: str = "$") -> "${named.name}":`).indent((fn) => {
      fn.line("obj = as_object(value, path)");
      fn.line("return cls(").indent((args) => {
        node.fields.forEach((item) =>
          args.line(`${snake(item.name)}=field(obj, ${str(item.name)}, path, ${decoder(ir, item.type, `types.${named.name}.${item.name}`)}, optional=${item.optional ? "True" : "False"}, nullable=${item.nullable ? "True" : "False"}),`),
        );
        args.line(`extra_fields={key: item for key, item in obj.items() if key not in ${keys}},`);
      });
      fn.line(")");
    });
    body.line();
    body.line("def to_json(self) -> Dict[str, Any]:").indent((fn) => {
      fn.line("data: Dict[str, Any] = dict(self.extra_fields)");
      node.fields.forEach((item) => {
        const field = `self.${snake(item.name)}`;
        const encoded = encoder(ir, item.type, field);
        const value = encoded === field ? field : `None if ${field} is None else ${encoded}`;
        if (item.optional) fn.line(`if self.${snake(item.name)} is not UNSET:`).indent((branch) => branch.line(`data[${str(item.name)}] = ${value}`));
        else fn.line(`data[${str(item.name)}] = ${value}`);
      });
      fn.line("return data");
    });
  });
  writer.line().line().line(`${keys} = frozenset({${node.fields.map((item) => str(item.name)).join(", ")}})`).line().line();
}

function emitUnion(writer: CodeWriter, named: NamedType, node: UnionType): void {
  const unknown = `Unknown${named.name}`;
  const fn = snake(named.name);
  writer.line("@dataclass(frozen=True)").line(`class ${unknown}:`).indent((body) => {
    docstring(body, [`A ${named.name} variant this SDK version does not know yet; raw keeps the data.`]);
    body.line("tag: str").line("raw: Dict[str, Any]").line();
    body.line("def to_json(self) -> Dict[str, Any]:").indent((method) => method.line("return dict(self.raw)"));
  });
  writer.line().line();
  writer.line(`${named.name} = Union[${[...node.variants.map((variant) => str(variant.type)), unknown].join(", ")}]`);
  if (named.doc !== undefined) writer.line(`"""${named.doc}"""`);
  writer.line().line();
  writer.line(`def decode_${fn}(value: Any, path: str = "$") -> Any:`).indent((body) => {
    body.line("obj = as_object(value, path)");
    body.line(`tag = as_string(obj.get(${str(node.discriminator)}), path + ${str(`.${node.discriminator}`)})`);
    node.variants.forEach((variant) => body.line(`if tag == ${str(variant.tag)}:`).indent((branch) => branch.line(`return ${variant.type}.from_json(obj, path)`)));
    body.line(`return ${unknown}(tag, obj)`);
  });
  writer.line().line();
  writer.line(`def encode_${fn}(value: Any) -> Dict[str, Any]:`).indent((body) => {
    docstring(body, [`The JSON form of a ${named.name}, including its "${node.discriminator}" tag; raw JSON passes through.`]);
    body.line("if isinstance(value, dict):").indent((branch) => branch.line("return value"));
    node.variants.forEach((variant) =>
      body.line(`if isinstance(value, ${variant.type}):`).indent((branch) => branch.line(`return {**value.to_json(), ${str(node.discriminator)}: ${str(variant.tag)}}`)),
    );
    body.line("return value.to_json()");
  });
  writer.line().line();
}

export function emitModels(ir: Ir, header: string): string {
  const body = python();
  ir.types.filter((named) => named.type.kind === "object").forEach((named) => emitObject(body, ir, named, named.type as ObjectType));
  ir.types.filter((named) => named.type.kind === "union").forEach((named) => emitUnion(body, named, named.type as UnionType));
  const text = body.toString();
  const used = HELPERS.filter((name) => new RegExp(`\\b${name}\\b`).test(text));
  const writer = python().line(header).line("from __future__ import annotations").line();
  writer.line("from dataclasses import dataclass, field as _field");
  writer.line("from decimal import Decimal  # noqa: F401");
  writer.line("from typing import Any, Dict, Iterable, List, Union  # noqa: F401").line();
  if (used.length > 0) writer.line(`from ._runtime.models import ${used.join(", ")}`);
  writer.line().line();
  text.split("\n").forEach((line) => writer.line(line));
  return writer.toString();
}

export function errorClass(name: string): string {
  return name.endsWith("Error") ? name : `${name}Error`;
}

export function emitErrors(ir: Ir, header: string): string {
  const statuses = new Map<string, number[]>();
  ir.operations.forEach((operation) => operation.errors.forEach((error) => statuses.set(error.name, [...(statuses.get(error.name) ?? []), error.status])));
  const writer = python().line(header).line("from ._runtime.errors import ApiError  # noqa: F401").line().line();
  [...statuses.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .forEach(([name, codes]) => {
      writer.line(`class ${errorClass(name)}(ApiError):`).indent((body) => docstring(body, [`Raised for HTTP ${[...new Set(codes)].sort().join(", ")} (${name}).`]));
      writer.line().line();
    });
  return writer.toString();
}
