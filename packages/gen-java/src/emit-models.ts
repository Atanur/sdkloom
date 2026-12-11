// Models: one immutable class with a builder per object, one interface per union, one exception per named error.

import type { CodeWriter } from "@sdkloom/codegen";
import { holdsSecret, kindOfVariant, objectVariants, variantLabel, wireName, type Field, type Ir, type NamedType, type ObjectType, type OneOfType, type UnionType } from "@sdkloom/ir";
import { camel, decoder, encoder, java, javadoc, javaType, pascal, str } from "./names.ts";

const RESERVED = new Set([
  "toJson", "toBuilder", "builder", "extraFields", "fromJson", "hashCode", "toString", "getClass", "encode",
  "wait", "notify", "notifyAll", "clone", "finalize",
]);

/** Simple names every model file imports; a model with one of these names would not compile. */
const IMPORTED = new Map([
  ...[
    "java.math.BigDecimal", "java.util.ArrayList", "java.util.Arrays", "java.util.Collections", "java.util.HashSet", "java.util.LinkedHashMap", "java.util.List", "java.util.Map", "java.util.Objects",
    "java.util.Optional", "java.util.Set", "java.util.stream.Collectors", "java.util.HashMap", "java.io.InputStream", "java.net.ProxySelector",
    "javax.net.ssl.SSLContext", "java.util.function.Consumer", "java.util.concurrent.CopyOnWriteArrayList",
  ].map((name): [string, string] => [name.slice(name.lastIndexOf(".") + 1), name]),
  ...["ApiException", "Clock", "ClientRuntime", "Decode", "Decoder", "EventListener", "FakeClock", "HttpResponse", "JdkTransport", "UrlConnectionTransport", "Webhooks", "WebhookSignatureException", "EventStream", "ServerSentEvent", "Links", "Waits", "MultipartForm", "Json", "JsonValue", "NonNull", "Nullable", "MiddlewareEntry", "MockTransport", "Observe", "OperationMock", "OperationSpec", "RawResult", "RecordedEvent", "SdkInfo", "Transport"].map(
    (name): [string, string] => [name, `the runtime class ${name}`],
  ),
]);

/** Fails generation for type names that would clash with imports or nested classes. */
export function checkTypeNames(ir: Ir): void {
  for (const named of ir.types) {
    const clash = IMPORTED.get(named.name);
    if (clash !== undefined) throw new Error(`type ${named.name} collides with ${clash}; rename the model`);
    if (named.name === "Builder" || named.name === "Raw") throw new Error(`type ${named.name} collides with the nested ${named.name} class; rename the model`);
  }
}

export const MODEL_IMPORTS = [
  "java.math.BigDecimal",
  "java.util.ArrayList",
  "java.util.Arrays",
  "java.util.Collections",
  "java.util.HashSet",
  "java.util.LinkedHashMap",
  "java.util.List",
  "java.util.Map",
  "java.util.Objects",
  "java.util.Optional",
  "java.util.Set",
  "java.util.stream.Collectors",
];

/** The start of every generated Java file: header comment, package and sorted imports. */
export function fileStart(header: string, pkg: string, imports: readonly string[]): CodeWriter {
  const writer = java().line(header).line(`package ${pkg};`).line();
  [...new Set(imports)].sort().forEach((name) => writer.line(`import ${name};`));
  return writer.line();
}

interface FieldInfo {
  readonly field: Field;
  readonly name: string;
  readonly has: string;
  readonly type: string;
  readonly path: string;
}

function fieldInfos(owner: string, items: readonly Field[]): FieldInfo[] {
  const infos: FieldInfo[] = items.map((item): FieldInfo => ({
    field: item,
    name: camel(item.name),
    has: `has${pascal(item.name)}`,
    type: javaType(item.type, `types.${owner}.${item.name}`),
    path: `types.${owner}.${item.name}`,
  }));
  // An optional field's presence method (hasNext) must not be another field's accessor: the field keeps its name and the
  // presence method becomes hasNextSet.
  const accessors = new Set(infos.map((info) => info.name));
  const settled = infos.map((info) => (info.field.optional && accessors.has(info.has) ? { ...info, has: `${info.has}Set` } : info));
  infos.splice(0, infos.length, ...settled);
  const taken = new Set([...RESERVED, ...infos.filter((info) => info.field.optional).map((info) => info.has)]);
  for (const info of infos) {
    if (taken.has(info.name)) throw new Error(`types.${owner}.${info.field.name}: the Java name ${info.name} is reserved for model methods; rename the field`);
  }
  return infos;
}

function copyIn(info: FieldInfo, source: string): string {
  if (info.field.type.kind === "list") return `${source} == null ? null : Collections.unmodifiableList(new ArrayList<>(${source}))`;
  if (info.field.type.kind === "map") return `${source} == null ? null : Collections.unmodifiableMap(new LinkedHashMap<>(${source}))`;
  return source;
}

export function deprecatedTags(deprecated: string | undefined): string[] {
  return deprecated === undefined ? [] : [`@deprecated ${deprecated}`];
}

function emitAccessors(body: CodeWriter, fields: readonly FieldInfo[]): void {
  for (const info of fields) {
    const doc = [info.field.doc ?? info.field.name, ...(info.field.optional ? ["", "Empty when the field was absent or null."] : [])];
    body.line();
    if (info.field.optional) {
      const tags = deprecatedTags(info.field.deprecated);
      javadoc(body, doc, tags);
      if (tags.length > 0) body.line("@Deprecated");
      body.line(`public Optional<${info.type}> ${info.name}() {`).indent((fn) => fn.line(`return Optional.ofNullable(${info.name});`)).line("}");
      body.line();
      javadoc(body, [`True when ${info.field.name} was set, even to null.`]);
      body.line(`public boolean ${info.has}() {`).indent((fn) => fn.line(`return ${info.has};`)).line("}");
    } else {
      const tags = deprecatedTags(info.field.deprecated);
      javadoc(body, [...doc, ...(info.field.nullable ? ["", "May be null."] : [])], tags);
      if (tags.length > 0) body.line("@Deprecated");
      // Static analysers (IDEs, Kotlin, NullAway) read these: a required field that cannot be null says so.
      body.line(info.field.nullable ? "@Nullable" : "@NonNull");
      body.line(`public ${info.type} ${info.name}() {`).indent((fn) => fn.line(`return ${info.name};`)).line("}");
    }
  }
}

function emitBuilder(body: CodeWriter, name: string, fields: readonly FieldInfo[]): void {
  javadoc(body, [`Builds ${name} values; required fields are checked by build().`]);
  body.line("public static final class Builder {").indent((builder) => {
    fields.forEach((info) => {
      builder.line(`private ${info.type} ${info.name};`);
      if (info.field.optional) builder.line(`private boolean ${info.has};`);
    });
    builder.line("private Map<String, Object> extraFields = new LinkedHashMap<>();").line();
    builder.line("private Builder() {").line("}");
    for (const info of fields) {
      builder.line();
      const tags = deprecatedTags(info.field.deprecated);
      javadoc(builder, [`Sets ${info.field.name}.`], tags);
      if (tags.length > 0) builder.line("@Deprecated");
      builder.line(`public Builder ${info.name}(${info.field.optional || info.field.nullable ? "@Nullable " : ""}${info.type} value) {`).indent((fn) => {
        fn.line(`this.${info.name} = value;`);
        if (info.field.optional) fn.line(`this.${info.has} = true;`);
        fn.line("return this;");
      });
      builder.line("}");
    }
    builder.line();
    javadoc(builder, ["Fields this SDK version does not know; they are sent back unchanged."]);
    builder.line("public Builder extraFields(Map<String, Object> value) {").indent((fn) => fn.line("this.extraFields = new LinkedHashMap<>(value);").line("return this;")).line("}");
    builder.line();
    javadoc(builder, [`Creates the ${name}; throws IllegalStateException when a required field is missing.`]);
    builder.line(`public ${name} build() {`).indent((fn) => fn.line(`return new ${name}(this);`)).line("}");
  });
  body.line("}");
}

function emitObject(ir: Ir, named: NamedType, node: ObjectType, unions: readonly string[], header: string, pkg: string): string {
  const name = named.name;
  const fields = fieldInfos(name, node.fields);
  const writer = fileStart(header, pkg, [...MODEL_IMPORTS, `${pkg}.runtime.Decode`, `${pkg}.runtime.Json`, `${pkg}.runtime.JsonValue`, `${pkg}.runtime.NonNull`, `${pkg}.runtime.Nullable`]);
  const tags = deprecatedTags(named.deprecated);
  javadoc(writer, [named.doc ?? name, "", "Immutable. Fields the server adds later are kept in extraFields() and sent back unchanged."], tags);
  if (tags.length > 0) writer.line("@Deprecated");
  writer.line(`public final class ${name} implements ${["JsonValue", ...unions].join(", ")} {`).indent((body) => {
    body.line(`private static final Set<String> KEYS = Collections.unmodifiableSet(new HashSet<>(Arrays.<String>asList(${node.fields.map((item) => str(wireName(item))).join(", ")})));`).line();
    fields.forEach((info) => {
      body.line(`private final ${info.type} ${info.name};`);
      if (info.field.optional) body.line(`private final boolean ${info.has};`);
    });
    body.line("private final Map<String, Object> extraFields;").line();

    body.line(`private ${name}(Builder builder) {`).indent((fn) => {
      fields
        .filter((info) => !info.field.optional && !info.field.nullable)
        .forEach((info) => fn.line(`if (builder.${info.name} == null) {`).indent((branch) => branch.line(`throw new IllegalStateException(${str(`${name}.${info.field.name} is required`)});`)).line("}"));
      fields.forEach((info) => {
        fn.line(`this.${info.name} = ${copyIn(info, `builder.${info.name}`)};`);
        if (info.field.optional) fn.line(`this.${info.has} = builder.${info.has};`);
      });
      fn.line("this.extraFields = Collections.unmodifiableMap(new LinkedHashMap<>(builder.extraFields));");
    });
    body.line("}");

    body.line();
    javadoc(body, [`A new builder for ${name}.`]);
    body.line("public static Builder builder() {").indent((fn) => fn.line("return new Builder();")).line("}");
    body.line();
    javadoc(body, ["A builder that starts from this value."]);
    body.line("public Builder toBuilder() {").indent((fn) => {
      fn.line("Builder builder = new Builder();");
      fields.forEach((info) => {
        fn.line(`builder.${info.name} = this.${info.name};`);
        if (info.field.optional) fn.line(`builder.${info.has} = this.${info.has};`);
      });
      fn.line("builder.extraFields = new LinkedHashMap<>(this.extraFields);").line("return builder;");
    });
    body.line("}");

    emitAccessors(body, fields);
    body.line();
    javadoc(body, ["Fields this SDK version does not know, as received."]);
    body.line("public Map<String, Object> extraFields() {").indent((fn) => fn.line("return extraFields;")).line("}");

    body.line();
    javadoc(body, [`Reads a ${name} from parsed JSON.`, "", "throws DecodeException naming the JSON path of the first mismatch"]);
    body.line(`public static ${name} fromJson(Object value) {`).indent((fn) => fn.line('return fromJson(value, "$");')).line("}");
    body.line();
    javadoc(body, [`Reads a ${name} from parsed JSON found at the given JSON path.`]);
    body.line(`public static ${name} fromJson(Object value, String path) {`).indent((fn) => {
      fn.line("Map<String, Object> obj = Decode.object(value, path);").line("Builder builder = new Builder();");
      fields.forEach((info) => {
        const wire = str(wireName(info.field));
        // A field of type unknown follows the field rules: null is an error unless the field is nullable.
        const read = info.field.type.kind === "primitive" && info.field.type.name === "unknown" ? "Decode.ANY_NON_NULL" : decoder(ir, info.field.type, info.path);
        const call = `Decode.<${info.type}>required(obj, ${wire}, path, ${read}, ${info.field.nullable})`;
        if (info.field.optional) {
          // Many servers send null for a field they leave out: null for an optional field that cannot be null is absent.
          fn.line(`if (${info.field.nullable ? `obj.containsKey(${wire})` : `obj.get(${wire}) != null`}) {`).indent((branch) => branch.line(`builder.${info.name} = ${call};`).line(`builder.${info.has} = true;`)).line("}");
        } else {
          fn.line(`builder.${info.name} = ${call};`);
        }
      });
      fn.line("builder.extraFields = new LinkedHashMap<>(Decode.extra(obj, KEYS));").line("return builder.build();");
    });
    body.line("}");

    body.line();
    javadoc(body, ["The JSON tree of this value: unset optional fields are left out, extra fields are kept."]);
    body.line("@Override").line("public Object toJson() {").indent((fn) => {
      fn.line("Map<String, Object> json$ = new LinkedHashMap<>(this.extraFields);");
      fields.forEach((info) => {
        const field = `this.${info.name}`;
        const value = `${field} == null ? null : ${encoder(ir, info.field.type, field)}`;
        if (info.field.optional) fn.line(`if (this.${info.has}) {`).indent((branch) => branch.line(`json$.put(${str(wireName(info.field))}, ${value});`)).line("}");
        else fn.line(`json$.put(${str(wireName(info.field))}, ${value});`);
      });
      fn.line("return json$;");
    });
    body.line("}");

    const compared = fields.flatMap((info) => (info.field.optional ? [info.name, info.has] : [info.name]));
    // byte[] compares by identity under equals and hashCode: models holding bytes (also in lists and maps) use the kit's content forms.
    const deep = fields.some((info) => info.type.includes("byte[]"));
    body.line();
    javadoc(body, ["Equal when every known field is equal; extra fields are not compared."]);
    body.line("@Override").line("public boolean equals(Object object$) {").indent((fn) => {
      fn.line("if (this == object$) {").indent((b) => b.line("return true;")).line("}");
      fn.line(`if (!(object$ instanceof ${name})) {`).indent((b) => b.line("return false;")).line("}");
      if (compared.length === 0) {
        fn.line("return true;");
      } else {
        const flags = new Set(fields.map((info) => info.has));
        fn.line(`${name} that$ = (${name}) object$;`);
        fn.line(`return ${compared.map((field) => (flags.has(field) && !fields.some((info) => info.name === field) ? `this.${field} == that$.${field}` : `${deep ? "Decode.same" : "Objects.equals"}(this.${field}, that$.${field})`)).join(" && ")};`);
      }
    });
    body.line("}");
    body.line().line("@Override").line("public int hashCode() {").indent((fn) => fn.line(`return ${deep ? `Decode.hash(Arrays.<Object>asList(${compared.map((field) => `this.${field}`).join(", ")}))` : `Objects.hash(${compared.map((field) => `this.${field}`).join(", ")})`};`)).line("}");
    // The JSON form shows every field, so a model with secrets writes it with their values replaced by [REDACTED].
    const secrets = node.fields.filter((item) => holdsSecret(item.type)).map((item) => str(wireName(item)));
    const shown = secrets.length === 0 ? "this" : `Json.redacted(toJson(), ${secrets.join(", ")})`;
    body.line().line("@Override").line("public String toString() {").indent((fn) => fn.line(`return ${str(name)} + Json.write(${shown});`)).line("}");
    body.line();
    emitBuilder(body, name, fields);
  });
  return writer.line("}").toString();
}

function emitUnion(named: NamedType, node: UnionType, header: string, pkg: string): string {
  const name = named.name;
  const writer = fileStart(header, pkg, ["java.util.LinkedHashMap", "java.util.Map", `${pkg}.runtime.Decode`, `${pkg}.runtime.JsonValue`]);
  javadoc(writer, [
    named.doc ?? name,
    "",
    `One of: ${node.variants.map((variant) => `${variant.type} ("${variant.tag}")`).join(", ")}, or Unknown${name} for a variant this SDK version does not know yet.`,
  ]);
  writer.line(`public interface ${name} extends JsonValue {`).indent((body) => {
    javadoc(body, [`Reads a ${name}, choosing the variant by the "${node.discriminator}" field.`]);
    body.line(`static ${name} fromJson(Object value) {`).indent((fn) => fn.line('return fromJson(value, "$");')).line("}");
    body.line();
    javadoc(body, [`Reads a ${name} found at the given JSON path.`]);
    body.line(`static ${name} fromJson(Object value, String path) {`).indent((fn) => {
      fn.line("Map<String, Object> obj = Decode.object(value, path);");
      fn.line(`String tag = Decode.string(obj.get(${str(node.discriminator)}), path + ${str(`.${node.discriminator}`)});`);
      node.variants.forEach((variant) =>
        fn.line(`if (tag.equals(${str(variant.tag)})) {`).indent((branch) => branch.line(`return ${variant.type}.fromJson(obj, path);`)).line("}"),
      );
      fn.line(`return new Unknown${name}(tag, obj);`);
    });
    body.line("}");
    body.line();
    javadoc(body, [`The JSON tree of a ${name}, including the "${node.discriminator}" field.`]);
    body.line(`static Object encode(${name} value) {`).indent((fn) => {
      node.variants.forEach((variant) =>
        fn.line(`if (value instanceof ${variant.type}) {`).indent((branch) => {
          branch.line("Map<String, Object> data = new LinkedHashMap<>(Decode.object(value.toJson(), \"$\"));");
          branch.line(`data.put(${str(node.discriminator)}, ${str(variant.tag)});`).line("return data;");
        }).line("}"),
      );
      fn.line("return value.toJson();");
    });
    body.line("}");
  });
  return writer.line("}").toString();
}

/** A oneOf: an immutable wrapper holding exactly one variant, with of<Variant> factories and as<Variant> accessors. */
function emitOneOf(ir: Ir, named: NamedType, node: OneOfType, header: string, pkg: string): string {
  const name = named.name;
  const known = node.variants.map((variant) => ({
    label: variantLabel(variant),
    kind: kindOfVariant(ir, variant),
    node: variant,
    type: javaType(variant, `types.${name}`),
    read: decoder(ir, variant, `types.${name}`),
    write: (expr: string): string => encoder(ir, variant, expr),
  }));
  if (known.some((variant) => variant.label === "Unknown")) throw new Error(`types.${name}: a variant labelled Unknown collides with the nested Unknown class that holds values of an unknown kind; rename it`);
  // The last variant keeps a value no other variant reads (a JSON kind none has, an object none matches) as received.
  const unknown = { label: "Unknown", type: "Unknown", write: (expr: string): string => `${expr}.raw()` };
  const variants = [...known, unknown];
  const objects = objectVariants(ir, node);
  const writer = fileStart(header, pkg, [...MODEL_IMPORTS, `${pkg}.runtime.Decode`, `${pkg}.runtime.Decoder`, `${pkg}.runtime.Json`, `${pkg}.runtime.JsonValue`]);
  const field = (label: string): string => `value${label}`;
  javadoc(writer, [
    named.doc ?? name,
    "",
    `One of: ${known.map((variant) => `${variant.type} (a JSON ${variant.kind})`).join(", ")}, or Unknown for a value of a kind this SDK version does not know. Create one with ${variants.map((variant) => `of${variant.label}`).join(" or ")}; ask which it is with the is methods and read it with the as methods.`,
  ], deprecatedTags(named.deprecated));
  writer.line(`public final class ${name} implements JsonValue {`).indent((body) => {
    javadoc(body, ["A value no variant reads, kept as received and written back unchanged."]);
    body.line("public static final class Unknown {").indent((unknownBody) => {
      unknownBody.line("private final Object raw;").line();
      javadoc(unknownBody, ["Wraps the raw JSON value."]);
      unknownBody.line("public Unknown(Object raw) {").indent((fn) => fn.line("this.raw = raw;")).line("}");
      unknownBody.line();
      javadoc(unknownBody, ["The JSON value as received."]);
      unknownBody.line("public Object raw() {").indent((fn) => fn.line("return raw;")).line("}");
      unknownBody.line().line("@Override").line("public boolean equals(Object other) {").indent((fn) => fn.line("return other instanceof Unknown && Objects.equals(((Unknown) other).raw, raw);")).line("}");
      unknownBody.line().line("@Override").line("public int hashCode() {").indent((fn) => fn.line("return Objects.hashCode(raw);")).line("}");
      unknownBody.line().line("@Override").line("public String toString() {").indent((fn) => fn.line('return "Unknown" + Json.write(raw);')).line("}");
    });
    body.line("}").line();
    variants.forEach((variant) => body.line(`private final ${variant.type} ${field(variant.label)};`));
    body.line().line(`private ${name}(${variants.map((variant) => `${variant.type} ${field(variant.label)}`).join(", ")}) {`).indent((fn) => {
      variants.forEach((variant) => fn.line(`this.${field(variant.label)} = ${field(variant.label)};`));
    });
    body.line("}");
    variants.forEach((variant) => {
      const others = variants.map((other) => (other === variant ? "value" : "null")).join(", ");
      body.line();
      javadoc(body, [`A ${name} holding a ${variant.type}.`]);
      body.line(`public static ${name} of${variant.label}(${variant.type} value) {`).indent((fn) => {
        fn.line("if (value == null) {").indent((branch) => branch.line(`throw new IllegalArgumentException(${str(`${name}.of${variant.label}: value is required`)});`)).line("}");
        fn.line(`return new ${name}(${others});`);
      });
      body.line("}");
    });
    variants.forEach((variant) => {
      body.line();
      javadoc(body, [`True when this holds a ${variant.type}.`]);
      body.line(`public boolean is${variant.label}() {`).indent((fn) => fn.line(`return ${field(variant.label)} != null;`)).line("}");
      body.line();
      javadoc(body, [`The ${variant.type}; empty when this holds another variant.`]);
      body.line(`public Optional<${variant.type}> as${variant.label}() {`).indent((fn) => fn.line(`return Optional.ofNullable(${field(variant.label)});`)).line("}");
    });
    body.line();
    javadoc(body, [`Reads a ${name} from parsed JSON, choosing the variant by its JSON kind.`]);
    body.line(`public static ${name} fromJson(Object value) {`).indent((fn) => fn.line('return fromJson(value, "$");')).line("}");
    body.line();
    javadoc(body, [`Reads a ${name} from parsed JSON found at the given JSON path.`, "", "A value of a JSON kind no variant has, or an object none of the object variants matches, becomes Unknown."]);
    body.line(`public static ${name} fromJson(Object value, String path) {`).indent((fn) => {
      fn.line("if (value == null) {").indent((branch) => branch.line(`throw Decode.oneOfMismatch(path, Arrays.<String>asList(${[...new Set(known.map((variant) => str(variant.kind)))].join(", ")}), value);`)).line("}");
      fn.line("switch (Decode.kind(value)) {").indent((cases) => {
        const emitted = new Set<string>();
        known.filter((variant) => variant.kind !== "object").forEach((variant) => {
          if (emitted.has(variant.kind)) return;
          emitted.add(variant.kind);
          cases.line(`case ${str(variant.kind)}: {`).indent((item) => {
            item.line(`Decoder<${variant.type}> read = ${variant.read};`);
            item.line(`return of${variant.label}(read.decode(value, path));`);
          }).line("}");
        });
        if (objects.length > 0) {
          cases.line('case "object": {').indent((item) => {
            item.line("Map<String, Object> obj = Decode.object(value, path);");
            for (const entry of objects) {
              const variant = known.find((candidate) => candidate.node === entry.variant);
              if (variant === undefined) continue;
              const read = (): void => {
                item.line(`Decoder<${variant.type}> read${variant.label} = ${variant.read};`);
                item.line(`return of${variant.label}(read${variant.label}.decode(value, path));`);
              };
              if (entry.required.length === 0) {
                read();
                return;
              }
              item.line(`if (obj.keySet().containsAll(Arrays.<String>asList(${entry.required.map(str).join(", ")}))) {`).indent(read).line("}");
            }
            if (!objects.some((entry) => entry.required.length === 0)) item.line("break;");
          }).line("}");
        }
        cases.line("default:").indent((item) => item.line("break;"));
      });
      fn.line("}");
      fn.line("return ofUnknown(new Unknown(value));");
    });
    body.line("}");
    body.line();
    javadoc(body, ["The JSON tree of this value."]);
    body.line("@Override").line("public Object toJson() {").indent((fn) => {
      variants.forEach((variant) => fn.line(`if (${field(variant.label)} != null) {`).indent((branch) => branch.line(`return ${variant.write(field(variant.label))};`)).line("}"));
      fn.line('throw new IllegalStateException("unreachable");');
    });
    body.line("}");
    body.line().line("@Override").line("public boolean equals(Object object$) {").indent((fn) => {
      fn.line("if (this == object$) {").indent((b) => b.line("return true;")).line("}");
      fn.line(`if (!(object$ instanceof ${name})) {`).indent((b) => b.line("return false;")).line("}");
      fn.line(`${name} that$ = (${name}) object$;`);
      fn.line(`return ${variants.map((variant) => `Decode.same(this.${field(variant.label)}, that$.${field(variant.label)})`).join(" && ")};`);
    });
    body.line("}");
    body.line().line("@Override").line("public int hashCode() {").indent((fn) => fn.line(`return Decode.hash(Arrays.<Object>asList(${variants.map((variant) => `this.${field(variant.label)}`).join(", ")}));`)).line("}");
    body.line().line("@Override").line("public String toString() {").indent((fn) => fn.line(`return ${str(name)} + Json.write(this);`)).line("}");
  });
  return writer.line("}").toString();
}

function emitUnknown(named: NamedType, header: string, pkg: string): string {
  const name = `Unknown${named.name}`;
  const writer = fileStart(header, pkg, ["java.util.Collections", "java.util.LinkedHashMap", "java.util.Map"]);
  javadoc(writer, [`A ${named.name} variant this SDK version does not know yet; raw() keeps all its data.`]);
  writer.line(`public final class ${name} implements ${named.name} {`).indent((body) => {
    body.line("private final String tag;").line("private final Map<String, Object> raw;").line();
    javadoc(body, ["Wraps an unknown variant."]);
    body.line(`public ${name}(String tag, Map<String, Object> raw) {`).indent((fn) => fn.line("this.tag = tag;").line("this.raw = Collections.unmodifiableMap(new LinkedHashMap<>(raw));")).line("}");
    body.line();
    javadoc(body, ["The discriminator value the server sent."]);
    body.line("public String tag() {").indent((fn) => fn.line("return tag;")).line("}");
    body.line();
    javadoc(body, ["Every field as received, including the discriminator."]);
    body.line("public Map<String, Object> raw() {").indent((fn) => fn.line("return raw;")).line("}");
    body.line().line("@Override").line("public Object toJson() {").indent((fn) => fn.line("return raw;")).line("}");
    body.line().line("@Override").line("public boolean equals(Object other) {").indent((fn) =>
      fn.line(`return other instanceof ${name} && ((${name}) other).raw.equals(raw);`),
    ).line("}");
    body.line().line("@Override").line("public int hashCode() {").indent((fn) => fn.line("return raw.hashCode();")).line("}");
    body.line().line("@Override").line("public String toString() {").indent((fn) => fn.line(`return ${str(name)} + raw;`)).line("}");
  });
  return writer.line("}").toString();
}

export function exceptionName(name: string): string {
  return `${name.replace(/(Error|Exception)$/, "")}Exception`;
}

export function emitException(name: string, statuses: readonly number[], header: string, pkg: string): string {
  const className = exceptionName(name);
  const writer = fileStart(header, pkg, [`${pkg}.runtime.ApiException`, `${pkg}.runtime.HttpResponse`]);
  javadoc(writer, [`Thrown for HTTP ${statuses.join(", ")} (${name}).`]);
  writer.line(`public class ${className} extends ApiException {`).indent((body) => {
    body.line("private static final long serialVersionUID = 1L;").line();
    javadoc(body, ["Created by the client from the response."]);
    body.line(`public ${className}(int status, Object body, HttpResponse response) {`).indent((fn) => fn.line(`super(status, body, response, ${str(name)});`)).line("}");
  });
  return writer.line("}").toString();
}

/** File name (without .java) → text, for every model, union and named error. */
export function emitModels(ir: Ir, header: string, pkg: string): Map<string, string> {
  checkTypeNames(ir);
  const files = new Map<string, string>();
  const unionsOf = new Map<string, string[]>();
  ir.types.forEach((named) => {
    if (named.type.kind !== "union") return;
    named.type.variants.forEach((variant) => unionsOf.set(variant.type, [...(unionsOf.get(variant.type) ?? []), named.name]));
  });
  for (const named of ir.types) {
    if (named.type.kind === "object") files.set(named.name, emitObject(ir, named, named.type, unionsOf.get(named.name) ?? [], header, pkg));
    if (named.type.kind === "oneOf") files.set(named.name, emitOneOf(ir, named, named.type, header, pkg));
    if (named.type.kind === "union") {
      files.set(named.name, emitUnion(named, named.type, header, pkg));
      files.set(`Unknown${named.name}`, emitUnknown(named, header, pkg));
    }
  }
  const statuses = new Map<string, number[]>();
  ir.operations.forEach((operation) => operation.errors.forEach((error) => statuses.set(error.name, [...(statuses.get(error.name) ?? []), error.status])));
  statuses.forEach((codes, name) => files.set(exceptionName(name), emitException(name, [...new Set(codes)].sort((a, b) => a - b), header, pkg)));
  return files;
}
