// models.go and errors.go of the SDK package.

import type { CodeWriter } from "@sdkloom/codegen";
import { holdsSecret, kindOfVariant, objectVariants, variantLabel, wireName, type Field, type Ir, type NamedType, type ObjectType, type OneOfType, type UnionType } from "@sdkloom/ir";
import { decoder, doc, encode, exported, fieldDecoder, fieldType, go, goType, indirectField, RUNTIME, str, encodeField, runtimeImport, type FieldShape } from "./names.ts";

const RESERVED = new Set(["ExtraFields", "ToJSON"]);

function deprecation(item: { readonly deprecated?: string }): string[] {
  return item.deprecated === undefined ? [] : ["", `Deprecated: ${item.deprecated}`];
}

/** One FormatModel argument for a field: plain, or redacted when it holds a secret. */
export function formatArgument(item: Pick<Field, "name" | "type" | "optional">, receiver: string): string {
  const name = exported(item.name);
  if (!holdsSecret(item.type)) return `${RUNTIME}.ShownField(${str(name)}, ${receiver}.${name})`;
  return item.optional ? `${RUNTIME}.OptSecretField(${str(name)}, ${receiver}.${name}.Set)` : `${RUNTIME}.SecretField(${str(name)})`;
}

/** String and GoString for a struct with secrets, so %v, %+v, %#v and logging libraries never print them. */
export function emitRedactedString(writer: CodeWriter, name: string, arguments_: readonly string[]): void {
  doc(writer, ["String shows the fields with secrets replaced by [REDACTED]; %v, %+v and %#v use it."]);
  writer.line(`func (m ${name}) String() string {`).indent((fn) => fn.line(`return ${RUNTIME}.FormatModel(${[str(name), ...arguments_].join(", ")})`));
  writer.line("}").line();
  doc(writer, ["GoString is String for %#v."]);
  writer.line(`func (m ${name}) GoString() string {`).indent((fn) => fn.line("return m.String()"));
  writer.line("}").line();
}

/**
 * The `json` struct tag naming the field's wire name, for tools that read tags (documentation, linters, other encoders).
 * encoding/json itself uses MarshalJSON and UnmarshalJSON below. A name a tag cannot hold is left untagged.
 */
function jsonTag(wire: string): string {
  return /^[\w$.:@ /-]+$/.test(wire) ? ` \`json:"${wire}"\`` : "";
}

/** The shape of a model field in Go: indirect when it closes a cycle of models. */
export function shape(ir: Ir, owner: string, item: Field): FieldShape {
  return { type: item.type, optional: item.optional, nullable: item.nullable, indirect: indirectField(ir, owner, item) };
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
      body.line(`${exported(item.name)} ${fieldType(shape(ir, named.name, item))}${jsonTag(wireName(item))}`);
    });
    body.line("// ExtraFields holds fields this SDK version does not know.");
    body.line("ExtraFields map[string]any `json:\"-\"`");
  });
  writer.line("}").line();

  if (node.fields.some((item) => holdsSecret(item.type))) {
    emitRedactedString(writer, name, [...node.fields.map((item) => formatArgument(item, "m")), `${RUNTIME}.ShownField("ExtraFields", m.ExtraFields)`]);
  }

  const keys = node.fields.map((item) => str(wireName(item))).join(", ");
  doc(writer, [`Decode${name} reads a ${name} from parsed JSON; path names it in errors, e.g. "$".`]);
  writer.line(`func Decode${name}(value any, path string) (${name}, error) {`).indent((fn) => {
    fn.line(`object, err := ${RUNTIME}.AsObject(value, path)`);
    fn.line("if err != nil {").indent((branch) => branch.line(`return ${name}{}, err`)).line("}");
    fn.line(`var result ${name}`);
    node.fields.forEach((item) => {
      const decode = fieldDecoder(ir, shape(ir, named.name, item), `types.${named.name}.${item.name}`);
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
        fn.line(`if value, ok := ${field}.Get(); ok {`).indent((branch) => branch.line(`data[${str(wireName(item))}] = ${encodeField(ir, shape(ir, named.name, item), "value")}`)).line("}");
      } else {
        fn.line(`data[${str(wireName(item))}] = ${encodeField(ir, shape(ir, named.name, item), field)}`);
      }
    });
    fn.line("return data");
  });
  writer.line("}").line();

  doc(writer, ["MarshalJSON writes the wire form (ToJSON), so encoding/json and the SDK agree on names, unset optional fields and extra fields."]);
  writer.line(`func (m ${name}) MarshalJSON() ([]byte, error) {`).indent((fn) => fn.line(`return ${RUNTIME}.EncodeJSON(m.ToJSON())`)).line("}").line();
  doc(writer, [`UnmarshalJSON reads the wire form with Decode${name}, so a field of the wrong kind is an error naming its path.`]);
  writer.line(`func (m *${name}) UnmarshalJSON(data []byte) error {`).indent((fn) => {
    fn.line(`value, err := ${RUNTIME}.ParseJSON(data)`);
    fn.line("if err != nil {").indent((branch) => branch.line("return err")).line("}");
    fn.line(`decoded, err := Decode${name}(value, "$")`);
    fn.line("if err != nil {").indent((branch) => branch.line("return err")).line("}");
    fn.line("*m = decoded").line("return nil");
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

/** A oneOf: a struct with one pointer per variant (exactly one is set), DecodeX, EncodeX and encoding/json methods. */
function emitOneOf(writer: CodeWriter, ir: Ir, named: NamedType, node: OneOfType): void {
  const name = exported(named.name);
  const variants = node.variants.map((variant) => ({
    field: exported(variantLabel(variant)),
    kind: kindOfVariant(ir, variant),
    type: goType(variant),
    node: variant,
  }));
  if (variants.some((variant) => variant.field === "Unknown")) throw new Error(`types.${named.name}: a oneOf variant is named Unknown, which the field holding a value of no known variant is called; use a named model for that variant`);
  doc(writer, [
    `${name} ${named.doc ?? "is one of several types told apart by their JSON kind."}`,
    "",
    `Exactly one field is set: ${variants.map((variant) => `${variant.field} (a JSON ${variant.kind})`).join(", ")}, or Unknown for a value no variant matches. It reads and writes itself as that value through encoding/json.`,
    ...deprecation(named),
  ]);
  writer.line(`type ${name} struct {`).indent((body) => {
    variants.forEach((variant) => {
      doc(body, [`${variant.field} is set when the value is a ${variant.type}.`]);
      body.line(`${variant.field} *${variant.type}`);
    });
    doc(body, ["Unknown holds the JSON value as received when no variant matches: a JSON kind no variant has, or an object with the required fields of none."]);
    body.line("Unknown any");
  });
  writer.line("}").line();

  const decodeVariant = (branch: CodeWriter, variant: (typeof variants)[number], source: string): void => {
    branch.line(`decoded, err := ${decoder(ir, variant.node, `types.${named.name}`)}(${source}, path)`);
    branch.line("if err != nil {").indent((inner) => inner.line(`return ${name}{}, err`)).line("}");
    branch.line(`return ${name}{${variant.field}: &decoded}, nil`);
  };
  const objects = objectVariants(ir, node);
  doc(writer, [`Decode${name} reads a ${name} by the JSON kind of the value; path names it in errors, e.g. "$".`, "An object is read as the first object variant whose required fields it has; a value no variant matches is kept in Unknown."]);
  writer.line(`func Decode${name}(value any, path string) (${name}, error) {`).indent((fn) => {
    fn.line("if value == nil {").indent((branch) => branch.line(`return ${name}{}, ${RUNTIME}.OneOfMismatch(path, []string{${variants.map((variant) => str(variant.kind)).join(", ")}}, value)`)).line("}");
    fn.line("switch " + `${RUNTIME}.JSONKind(value) {`);
    variants
      .filter((variant) => variant.kind !== "object")
      .forEach((variant) => {
        fn.line(`case ${str(variant.kind)}:`);
        fn.indent((branch) => decodeVariant(branch, variant, "value"));
      });
    if (objects.length > 0) {
      fn.line('case "object":').indent((branch) => {
        branch.line("object := value.(map[string]any)");
        objects.forEach((entry) => {
          const variant = variants.find((candidate) => candidate.node === entry.variant) as (typeof variants)[number];
          branch.line(`if ${RUNTIME}.HasKeys(object${entry.required.map((key) => `, ${str(key)}`).join("")}) {`).indent((inner) => decodeVariant(inner, variant, "object")).line("}");
        });
      });
    }
    fn.line("}");
    fn.line(`return ${name}{Unknown: value}, nil`);
  });
  writer.line("}").line();

  doc(writer, [`Encode${name} is the JSON form of a ${name}.`]);
  writer.line(`func Encode${name}(value ${name}) any {`).indent((fn) => {
    fn.line("if value.Unknown != nil {").indent((branch) => branch.line("return value.Unknown")).line("}");
    variants.forEach((variant) => {
      fn.line(`if value.${variant.field} != nil {`).indent((branch) => branch.line(`return ${encode(ir, variant.node, `*value.${variant.field}`)}`)).line("}");
    });
    fn.line("return nil");
  });
  writer.line("}").line();

  doc(writer, ["MarshalJSON writes the value that is set."]);
  writer.line(`func (v ${name}) MarshalJSON() ([]byte, error) {`).indent((fn) => fn.line(`return ${RUNTIME}.EncodeJSON(Encode${name}(v))`)).line("}").line();
  doc(writer, ["UnmarshalJSON reads the variant that matches the JSON kind."]);
  writer.line(`func (v *${name}) UnmarshalJSON(data []byte) error {`).indent((fn) => {
    fn.line(`parsed, err := ${RUNTIME}.ParseJSON(data)`);
    fn.line("if err != nil {").indent((branch) => branch.line("return err")).line("}");
    fn.line(`decoded, err := Decode${name}(parsed, "$")`);
    fn.line("if err != nil {").indent((branch) => branch.line("return err")).line("}");
    fn.line("*v = decoded");
    fn.line("return nil");
  });
  writer.line("}").line();
}

export function emitModels(ir: Ir, header: string, pkg: string, module: string): string {
  const body = go();
  ir.types.filter((named) => named.type.kind === "object").forEach((named) => emitObject(body, ir, named, named.type as ObjectType));
  ir.types.filter((named) => named.type.kind === "union").forEach((named) => emitUnion(body, named, named.type as UnionType));
  ir.types.filter((named) => named.type.kind === "oneOf").forEach((named) => emitOneOf(body, ir, named, named.type as OneOfType));
  const writer = go().line(header).line(`package ${pkg}`).line();
  writer.line(`import ${str(runtimeImport(module))}`).line();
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
  writer.line(`import ${str(runtimeImport(module))}`).line();
  writer.line(`var _ *${RUNTIME}.APIError`).line();
  [...statuses.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .forEach(([name, codes]) => {
      const type = errorType(name);
      doc(writer, [`${type} is returned (as a *${type}) for HTTP ${[...new Set(codes)].sort().join(", ")} (${name}); match it with errors.As(err, &target) where target is a *${type}.`]);
      writer.line(`type ${type} struct {`).indent((body) => body.line(`*${RUNTIME}.APIError`)).line("}").line();
      doc(writer, ["Unwrap gives the APIError, so errors.As finds it too."]);
      writer.line(`func (e *${type}) Unwrap() error {`).indent((fn) => fn.line("return e.APIError")).line("}").line();
    });
  return writer.toString();
}
