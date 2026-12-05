// <module>/testing.py: mock_client() and deterministic examples.

import type { Field, Ir } from "@sdkloom/ir";
import { clientName, configFields } from "./emit-client.ts";
import { python } from "./emit-models.ts";
import { decoder, docstring, encoder, example, snake, str } from "./names.ts";

const MOCK_BASE_URL = "http://mock.sdkloom.invalid";

function placeholder(item: Field): string {
  const type = item.type;
  if (type.kind === "enum") return str(type.values[0] ?? "");
  if (type.kind === "primitive" && (type.name === "int" || type.name === "number")) return "0";
  if (type.kind === "primitive" && type.name === "bool") return "False";
  if (type.kind === "primitive" && ["string", "secret", "decimal", "datetime"].includes(type.name)) return str("test");
  throw new Error(`config field ${item.name}: mock_client() cannot invent a value`);
}

export function emitTesting(ir: Ir, header: string): string {
  const client = clientName(ir);
  const writer = python().line(header).line("from __future__ import annotations").line();
  writer.line("from dataclasses import replace").line("from decimal import Decimal  # noqa: F401").line("from typing import Any, List, Tuple").line();
  writer.line("from ._runtime.models import as_boolean, as_decimal, as_enum, as_integer, as_list, as_map, as_number, as_string  # noqa: F401");
  writer.line("from ._runtime.testing import FakeClock, MockTransport, OperationMock");
  writer.line(`from .client import ${client}`);
  writer.line("from .models import *  # noqa: F401,F403").line().line();
  writer.line(`_MOCK_BASE_URL = ${str(MOCK_BASE_URL)}`).line().line();

  writer.line(`class ${ir.name}Mock:`).indent((body) => {
    docstring(body, ["One OperationMock per operation, plus the transport, the fake clock and recorded events."]);
    body.line("def __init__(self, transport: MockTransport, clock: FakeClock, events: List[Tuple[str, Any]]) -> None:").indent((fn) => {
      fn.line("self.transport = transport").line("self.clock = clock").line("self.events = events");
      ir.operations.forEach((operation) => {
        const decode = operation.returns !== undefined && !(operation.returns.kind === "primitive" && ["bytes", "stream"].includes(operation.returns.name))
          ? `, ${decoder(ir, operation.returns, `operations.${operation.name}.returns`)}`
          : "";
        const encoded = operation.returns === undefined || decode === "" ? "value" : encoder(ir, operation.returns, "value");
        const encode = encoded === "value" ? "" : `, lambda value: ${encoded}`;
        fn.line(`self.${snake(operation.name)} = OperationMock(${str(operation.name)}, transport.route(${str(operation.method)}, ${str(operation.path)})${decode}${encode})`);
      });
    });
  });
  writer.line().line();

  writer.line(`def mock_client(**options: Any) -> Tuple[${client}, ${ir.name}Mock]:`).indent((fn) => {
    docstring(fn, [`A ${client} answered by typed mocks: middleware still runs, the clock is fake and events are recorded.`]);
    fn.line("transport = MockTransport()").line("clock = FakeClock()").line("events: List[Tuple[str, Any]] = []");
    fn.line('user_listener = options.pop("on_event", None)').line();
    fn.line("def listener(name: str, fields: Any) -> None:").indent((inner) => {
      inner.line("events.append((name, fields))");
      inner.line("if user_listener is not None:").indent((branch) => branch.line("user_listener(name, fields)"));
    });
    fn.line();
    fn.line(`settings: Any = {${configFields(ir).filter((item) => !item.optional).map((item) => `${str(snake(item.name))}: ${placeholder(item)}`).join(", ")}}`);
    fn.line("settings.update(options)");
    fn.line(`client = ${client}(**settings, base_url=_MOCK_BASE_URL, transport=transport.send, clock=clock, on_event=listener)`);
    fn.line(`return client, ${ir.name}Mock(transport, clock, events)`);
  });
  writer.line().line();

  writer.line("class _Examples:").indent((body) => {
    docstring(body, ["Small, valid example values; pass overrides for the fields a test cares about."]);
    ir.types.forEach((named) => {
      const type = named.type;
      body.line();
      if (type.kind === "object") {
        const required = type.fields
          .filter((item) => !item.optional)
          .map((item) => `${snake(item.name)}=${item.nullable ? "None" : example(item.type, `types.${named.name}.${item.name}`)}`);
        body.line(`def ${named.name}(self, **overrides: Any) -> Any:`).indent((fn) => fn.line(`return replace(${named.name}(${required.join(", ")}), **overrides)`));
      } else if (type.kind === "union") {
        const first = type.variants[0];
        if (first === undefined) throw new Error(`types.${named.name}: a union needs a variant`);
        body.line(`def ${named.name}(self) -> Any:`).indent((fn) => fn.line(`return self.${first.type}()`));
      }
    });
  });
  writer.line().line().line("examples = _Examples()");
  return writer.toString();
}
