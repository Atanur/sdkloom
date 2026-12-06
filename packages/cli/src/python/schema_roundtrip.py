"""Decodes and re-encodes schema samples with a generated Python SDK. Standard library only; Python 2.7 and 3.

Reads {"sdk", "module", "cases": [{"id", "type", "union", "snake", "value"}]} as JSON on stdin and prints
[{"id", "outcome": {"ok", "value"} | {"ok", "error", "message"}}] as JSON on stdout.
"""

from __future__ import absolute_import, division, unicode_literals

import importlib
import json
import sys

try:
    text = unicode  # noqa: F821 - Python 2.7, where str is bytes
except NameError:
    text = str


def round_trip(models, plain, case):
    if case["union"]:
        decoded = getattr(models, "decode_" + case["snake"])(case["value"])
        # A oneOf has an encode_ function only when one of its variants needs help (a union inside it).
        encode = getattr(models, "encode_" + case["snake"], None)
        return plain(decoded if encode is None else encode(decoded))
    return plain(getattr(models, case["type"]).from_json(case["value"]).to_json())


def main():
    plan = json.load(sys.stdin)
    sys.path.insert(0, str(plan["sdk"]))
    models = importlib.import_module(str(plan["module"] + ".models"))
    plain = importlib.import_module(str(plan["module"] + "._runtime.models")).to_plain
    results = []
    for case in plan["cases"]:
        try:
            outcome = {"ok": True, "value": round_trip(models, plain, case)}
        except Exception as error:  # noqa: BLE001 - every failure is reported, not raised
            outcome = {"ok": False, "error": type(error).__name__, "message": text(error)}
        results.append({"id": case["id"], "outcome": outcome})
    json.dump(results, sys.stdout, default=text)


if __name__ == "__main__":
    main()
