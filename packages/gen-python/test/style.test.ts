import { test } from "node:test";
import assert from "node:assert/strict";
import { createCodeWriter } from "@sdkloom/codegen";
import { assign, classLine, def, PY3, preamble, typingImport } from "../src/style.ts";

const PY27 = { py27: true };

test("Python 3 def lines keep annotations and keyword-only parameters", () => {
  assert.equal(def(PY3, "get", [["self"], ["id", "str"], "*", ["limit", "int", "UNSET"], ["**rest", "Any"]], "Order"), "def get(self, id: str, *, limit: int = UNSET, **rest: Any) -> Order:");
});

test("Python 2.7 def lines drop annotations and move required parameters ahead of defaults", () => {
  assert.equal(def(PY27, "__init__", [["self"], "*", ["timeout", "int", "60"], ["api_key", "str"], ["**rest", "Any"]], "None"), "def __init__(self, api_key, timeout=60, **rest):");
});

test("assignments, classes, preambles and typing imports follow the style", () => {
  assert.equal(assign(PY3, "data", "Dict[str, Any]", "{}"), "data: Dict[str, Any] = {}");
  assert.equal(assign(PY27, "data", "Dict[str, Any]", "{}"), "data = {}");
  assert.equal(classLine(PY3, "Mock"), "class Mock:");
  assert.equal(classLine(PY27, "Mock"), "class Mock(object):");
  assert.equal(classLine(PY27, "Order", "Record"), "class Order(Record):");

  const writer = (style: { readonly py27: boolean }): string => typingImport(preamble(createCodeWriter({ indent: "    " }), style), style, "Any").toString();
  assert.equal(writer(PY3), "from __future__ import annotations\n\nfrom typing import Any  # noqa: F401\n");
  assert.match(writer(PY27), /^# -\*- coding: utf-8 -\*-\nfrom __future__ import absolute_import, division, unicode_literals\n\ntry:  .*\n    from typing import Any  # noqa: F401\nexcept ImportError:.*\n    pass\n$/);
});
