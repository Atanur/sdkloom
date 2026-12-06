"""Runs one sdkloom scenario call through a generated Python SDK's async client. Python 3.8 and later; standard library only.

Kept apart from scenario_harness.py, which also runs on Python 2.7 and must not contain async syntax. The harness imports
this module only for a plan that asks for the async client, and reports what it raises like any other failure.
"""

import asyncio


def call(client, case, positional, plain):
    """The outcome of the scenario's call through client (an Async<Name>Client), in the harness's observation format."""

    async def run():
        method = case["method"]
        keywords = case["keywords"]
        if case.get("events"):
            # Server-sent events: every event the stream delivers, with its data as JSON.
            stream = getattr(client, method)(*positional, **keywords)
            return {"ok": True, "value": [{"event": event.event, "id": event.id, "data": plain(event.data)} async for event in stream]}
        if case.get("all"):
            # The operation's async iterator over every page, e.g. list_payments_all.
            items = getattr(client, method + "_all")(*positional, **keywords)
            return {"ok": True, "value": [plain(item) async for item in items]}
        name = method + ("_and_wait" if case.get("wait") else "")
        return {"ok": True, "value": plain(await getattr(client, name)(*positional, **keywords))}

    return asyncio.run(run())
