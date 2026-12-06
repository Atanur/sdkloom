// models.go and errors.go of the SDK package.

import type { CodeWriter } from "@sdkloom/codegen";
import { wireName, type Ir, type NamedType, type ObjectType, type UnionType } from "@sdkloom/ir";
import { decoder, doc, encodeField, exported, fieldType, go, RUNTIME, str } from "./names.ts";

const RESERVED = new Set(["ExtraFields", "ToJSON"]);

function deprecation(item: { readonly deprecated?: string }): string[] {
  return item.deprecated === undefined ? [] : ["", `Deprecated: ${item.deprecated}`];
}

function emitObject(writer: CodeWriter, ir: Ir, named: NamedType, node: ObjectType): void {
  const name = exported(named.name);
  node.fields.forEach((item) => {
    if (RESERVED.has(exported(item.name))) throw new Error(`types.${named.name}.${item.name}: the Go name ${exported(item.name)} is reserved for model methods; rename the field`);
  });
  doc(writer, [`${name} ${named.doc ?? ""}`.trim(), "", "Fields the server adds later are kept in ExtraFields and sent back unchanged.", ...deprecation(named)]);
  writer.line(`type ${name} struct {`).indent((body) => {
    node.fields.forEach((item) => {
      doc(body, [...(item.doc === undefined ? [] : [item.doc]), ...(item.deprecated === undefined ? [] : [`Deprecated: ${item.deprecated}`])]);
      body.line(`${exported(item.name)} ${fieldType(item)}`);
    });
    body.line("// ExtraFields holds fields this SDK version does not know.");
    body.line("ExtraFields map[string]any");
  });
  writer.line("}").line();

  const keys = node.fields.map((item) => str(wireName(item))).join(", ");
  doc(writer, [`Decode${name} reads a ${name} from parsed JSON; path names it in errors, e.g. "$".`]);
  writer.line(`func Decode${name}(value any, path string) (${name}, error) {`).indent((fn) => {
    fn.line(`object, err := ${RUNTIME}.AsObject(value, path)`);
    fn.line("if err != nil {").indent((branch) => branch.line(`return ${name}{}, err`)).line("}");
    fn.line(`var result ${name}`);
    node.fields.forEach((item) => {
      const base = decoder(ir, item.type, `types.${named.name}.${item.name}`);
      const decode = item.nullable ? `${RUNTIME}.Nullable(${base})` : base;
      fn.line(`if result.${exported(item.name)}, err = ${RUNTIME}.${item.optional ? "Optional" : "Required"}(object, ${str(wireName(item))}, path, ${decode}); err != nil {`);
      fn.indent((branch) => branch.line(`return ${name}{}, err`)).line("}");
    });
    fn.line(`result.ExtraFields = ${RUNTIME}.Extra(object${keys === "" ? "" : `, ${keys}`})`);
    fn.line("return result, nil");
  });
  writer.line("}").line();

  doc(writer, ["ToJSON is the JSON form, extra fields included."]);
  writer.line(`func (m ${name}) ToJSON() map[string]any {`).indent((fn) => {
    fn.line("data := map[string]any{}");
    fn.line("for key, value := range m.ExtraFields {").indent((loop) => loop.line("data[key] = value")).line("}");
    node.fields.forEach((item) => {
      const field = `m.${exported(item.name)}`;
      if (item.optional) {
        fn.line(`if value, ok := ${field}.Get(); ok {`).indent((branch) => branch.line(`data[${str(wireName(item))}] = ${encodeField(ir, item, "value")}`)).line("}");
      } else {
        fn.line(`data[${str(wireName(item))}] = ${encodeField(ir, item, field)}`);
      }
    });
    fn.line("return data");
  });
  writer.line("}").line();
}

function emitUnion(writer: CodeWriter, named: NamedType, node: UnionType): void {
  const name = exported(named.name);
  const unknown = `Unknown${name}`;
  const marker = `is${name}`;
  doc(writer, [`${name} ${named.doc ?? ""}`.trim(), "", `One of ${[...node.variants.map((variant) => exported(variant.type)), unknown].join(", ")}; switch on its type.`, ...deprecation(named)]);
  writer.line(`type ${name} interface {`).indent((body) => body.line(`${marker}()`)).line("}").line();
  node.variants.forEach((variant) => writer.line(`func (${exported(variant.type)}) ${marker}() {}`));
  writer.line();
  doc(writer, [`${unknown} is a ${name} variant this SDK version does not know yet; Raw keeps the data.`]);
  writer.line(`type ${unknown} struct {`).indent((body) => body.line("Tag string").line("Raw map[string]any")).line("}").line();
  writer.line(`func (${unknown}) ${marker}() {}`).line();
  doc(writer, ["ToJSON is the data as received."]);
  writer.line(`func (u ${unknown}) ToJSON() map[string]any {`).indent((fn) => {
    fn.line("data := map[string]any{}");
    fn.line("for key, value := range u.Raw {").indent((loop) => loop.line("data[key] = value")).line("}");
    fn.line("return data");
  });
  writer.line("}").line();

  doc(writer, [`Decode${name} reads a ${name} by its ${str(node.discriminator)} tag; an unknown tag gives ${unknown}.`]);
  writer.line(`func Decode${name}(value any, path string) (${name}, error) {`).indent((fn) => {
    fn.line(`object, err := ${RUNTIME}.AsObject(value, path)`);
    fn.line("if err != nil {").indent((branch) => branch.line("return nil, err")).line("}");
    fn.line(`tag, err := ${RUNTIME}.AsString(object[${str(node.discriminator)}], path+${str(`.${node.discriminator}`)})`);
    fn.line("if err != nil {").indent((branch) => branch.line("return nil, err")).line("}");
    fn.line("switch tag {");
    node.variants.forEach((variant) => {
      fn.line(`case ${str(variant.tag)}:`);
      fn.indent((branch) => branch.line(`return Decode${exported(variant.type)}(object, path)`));
    });
    fn.line("}");
    fn.line(`return ${unknown}{Tag: tag, Raw: object}, nil`);
  });
  writer.line("}").line();

  doc(writer, [`Encode${name} is the JSON form of a ${name}, including its ${str(node.discriminator)} tag.`]);
  writer.line(`func Encode${name}(value ${name}) any {`).indent((fn) => {
    fn.line("switch v := value.(type) {");
    node.variants.forEach((variant) => {
      fn.line(`case ${exported(variant.type)}:`);
      fn.indent((branch) => {
        branch.line("data := v.ToJSON()");
        branch.line(`data[${str(node.discriminator)}] = ${str(variant.tag)}`);
        branch.line("return data");
      });
    });
    fn.line(`case ${unknown}:`).indent((branch) => branch.line("return v.ToJSON()"));
    fn.line("}");
    fn.line("return nil");
  });
  writer.line("}").line();
}

export function emitModels(ir: Ir, header: string, pkg: string, module: string): string {
  const body = go();
  ir.types.filter((named) => named.type.kind === "object").forEach((named) => emitObject(body, ir, named, named.type as ObjectType));
  ir.types.filter((named) => named.type.kind === "union").forEach((named) => emitUnion(body, named, named.type as UnionType));
  const writer = go().line(header).line(`package ${pkg}`).line();
  writer.line(`import ${str(`${module}/${RUNTIME}`)}`).line();
  writer.line(`var _ = ${RUNTIME}.AsString`).line();
  return `${writer.toString()}${body.toString()}`;
}

export function errorType(name: string): string {
  return `${exported(name.replace(/(Error|Exception)$/, ""))}Error`;
}

export function emitErrors(ir: Ir, header: string, pkg: string, module: string): string {
  const statuses = new Map<string, number[]>();
  ir.operations.forEach((operation) => operation.errors.forEach((error) => statuses.set(error.name, [...(statuses.get(error.name) ?? []), error.status])));
  const writer = go().line(header).line(`package ${pkg}`).line();
  writer.line(`import ${str(`${module}/${RUNTIME}`)}`).line();
  writer.line(`var _ *${RUNTIME}.APIError`).line();
  [...statuses.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .forEach(([name, codes]) => {
      const type = errorType(name);
      doc(writer, [`${type} is returned for HTTP ${[...new Set(codes)].sort().join(", ")} (${name}); match it with errors.As.`]);
      writer.line(`type ${type} struct {`).indent((body) => body.line(`*${RUNTIME}.APIError`)).line("}").line();
      doc(writer, ["Unwrap gives the APIError, so errors.As finds it too."]);
      writer.line(`func (e ${type}) Unwrap() error {`).indent((fn) => fn.line("return e.APIError")).line("}").line();
    });
  return writer.toString();
}
