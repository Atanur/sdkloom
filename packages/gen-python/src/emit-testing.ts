// <module>/testing.py: mock_client() and deterministic examples.

import { textResult, type Field, type Ir } from "@sdkloom/ir";
import { asyncClientName, clientName, configFields, textEvents } from "./emit-client.ts";
import { python } from "./emit-models.ts";
import { decoder, docstring, encoder, example, exampleVariant, resultDecoder, resultEncoder, snake, str } from "./names.ts";
import { assign, classLine, def, PY3, preamble, typingImport, type PythonStyle } from "./style.ts";

const MOCK_BASE_URL = "http://mock.sdkloom.invalid";

function placeholder(item: Field): string {
  const type = item.type;
  if (type.kind === "enum") return str(type.values[0] ?? "");
  if (type.kind === "primitive" && (type.name === "int" || type.name === "int64" || type.name === "number")) return "0";
  if (type.kind === "primitive" && type.name === "bool") return "False";
  if (type.kind === "primitive" && ["string", "secret", "decimal"].includes(type.name)) return str("test");
  if (type.kind === "primitive" && type.name === "datetime") return str("2026-01-01T00:00:00Z");
  if (type.kind === "primitive" && type.name === "date") return str("2026-01-01");
  if (type.kind === "primitive" && type.name === "uuid") return str("00000000-0000-4000-8000-000000000000");
  throw new Error(`config field ${item.name}: mock_client() cannot invent a value`);
}

export function emitTesting(ir: Ir, header: string, style: PythonStyle = PY3, asynchronous = false): string {
  const client = clientName(ir);
  const writer = preamble(python().line(header), style);
  if (!style.py27) writer.line("from dataclasses import replace");
  writer.line("from decimal import Decimal  # noqa: F401");
  typingImport(writer, style, "Any, List, Tuple").line();
  if (style.py27) writer.line("from ._runtime.compat import replace");
  writer.line("from ._runtime.models import as_boolean, as_bytes, as_date, as_datetime, as_decimal, as_enum, as_integer, as_list, as_map, as_number, as_string, as_unknown, as_uuid  # noqa: F401");
  writer.line("from ._runtime.testing import FakeClock, MockTransport, OperationMock");
  writer.line(`from .client import ${client}${asynchronous ? `, ${asyncClientName(ir)}` : ""}`);
  writer.line("from .models import *  # noqa: F401,F403").line().line();
  writer.line(`_MOCK_BASE_URL = ${str(MOCK_BASE_URL)}`).line().line();

  writer.line(classLine(style, `${ir.name}Mock`)).indent((body) => {
    docstring(body, ["One OperationMock per operation, plus the transport, the fake clock and recorded events."]);
    body.line(def(style, "__init__", [["self"], ["transport", "MockTransport"], ["clock", "FakeClock"], ["events", "List[Tuple[str, Any]]"]], "None")).indent((fn) => {
      fn.line("self.transport = transport").line("self.clock = clock").line("self.events = events");
      ir.operations.forEach((operation) => {
        if (operation.events !== undefined) {
          const typed = !textEvents(operation.events);
          const check = typed ? decoder(ir, operation.events, `operations.${operation.name}.events`) : "None";
          const encoded = typed ? encoder(ir, operation.events, "value") : "value";
          const encodeEvent = encoded === "value" ? "None" : `lambda value: ${encoded}`;
          fn.line(`self.${snake(operation.name)} = OperationMock(${str(operation.name)}, transport.route(${str(operation.method)}, ${str(operation.path)}), ${check}, ${encodeEvent}, events=True)`);
          return;
        }
        if (textResult(operation)) {
          fn.line(`self.${snake(operation.name)} = OperationMock(${str(operation.name)}, transport.route(${str(operation.method)}, ${str(operation.path)}), text=True)`);
          return;
        }
        const decode = operation.returns !== undefined && !(operation.returns.kind === "primitive" && ["bytes", "stream"].includes(operation.returns.name))
          ? `, ${resultDecoder(ir, operation, operation.returns)}`
          : "";
        const encoded = operation.returns === undefined || decode === "" ? "value" : resultEncoder(ir, operation, operation.returns, "value");
        const encode = encoded === "value" ? "" : `, lambda value: ${encoded}`;
        fn.line(`self.${snake(operation.name)} = OperationMock(${str(operation.name)}, transport.route(${str(operation.method)}, ${str(operation.path)})${decode}${encode})`);
      });
    });
  });
  writer.line().line();

  const factories = [
    { name: "mock_client", client, doc: `A ${client} answered by typed mocks: middleware still runs, the clock is fake and events are recorded.` },
    ...(asynchronous
      ? [{ name: "async_mock_client", client: asyncClientName(ir), doc: `Like mock_client, with an ${asyncClientName(ir)}: the mocks answer on the client's worker thread, so tests await calls as in production code.` }]
      : []),
  ];
  for (const factory of factories) {
    writer.line(def(style, factory.name, [["**options", "Any"]], `Tuple[${factory.client}, ${ir.name}Mock]`)).indent((fn) => {
      docstring(fn, [factory.doc]);
      fn.line("transport = MockTransport()").line("clock = FakeClock()").line(assign(style, "events", "List[Tuple[str, Any]]", "[]"));
      fn.line('given = options.pop("on_event", None)');
      fn.line("user_listeners = (given,) if callable(given) else tuple(given or ())").line();
      fn.line(def(style, "listener", [["name", "str"], ["fields", "Any"]], "None")).indent((inner) => {
        inner.line("events.append((name, fields))");
        inner.line("for user in user_listeners:").indent((branch) => branch.line("user(name, fields)"));
      });
      fn.line();
      fn.line(assign(style, "settings", "Any", `{${configFields(ir).filter((item) => !item.optional).map((item) => `${str(snake(item.name))}: ${placeholder(item)}`).join(", ")}}`));
      fn.line("settings.update(options)");
      // Named arguments before **settings: Python 2.7 allows nothing after **.
      fn.line(`client = ${factory.client}(base_url=_MOCK_BASE_URL, transport=transport.send, clock=clock, on_event=(listener,), **settings)`);
      fn.line(`return client, ${ir.name}Mock(transport, clock, events)`);
    });
    writer.line().line();
  }

  writer.line(classLine(style, "_Examples")).indent((body) => {
    docstring(body, ["Small, valid example values; pass overrides for the fields a test cares about."]);
    ir.types.forEach((named) => {
      const type = named.type;
      body.line();
      if (type.kind === "object") {
        const required = type.fields
          .filter((item) => !item.optional)
          .map((item) => `${snake(item.name)}=${item.nullable ? "None" : example(item.type, `types.${named.name}.${item.name}`)}`);
        body.line(def(style, named.name, [["self"], ["**overrides", "Any"]], "Any")).indent((fn) => fn.line(`return replace(${named.name}(${required.join(", ")}), **overrides)`));
      } else if (type.kind === "oneOf") {
        const first = exampleVariant(ir, type.variants);
        if (first === undefined) throw new Error(`types.${named.name}: a oneOf needs a variant`);
        body.line(def(style, named.name, [["self"]], "Any")).indent((fn) => fn.line(`return ${example(first, `types.${named.name}`)}`));
      } else if (type.kind === "union") {
        const first = exampleVariant(ir, type.variants);
        if (first === undefined) throw new Error(`types.${named.name}: a union needs a variant`);
        body.line(def(style, named.name, [["self"]], "Any")).indent((fn) => fn.line(`return self.${first.type}()`));
      }
    });
  });
  writer.line().line().line("examples = _Examples()");
  return writer.toString();
}
