# sdkloom Python kit: reading a stream of server-sent events.

from __future__ import absolute_import, division, unicode_literals

import codecs
import re

from .compat import Record, json_loads, message_of, raise_from
from .models import DecodeError, encode_json

try:  # type names for annotations; Python 2.7 has no typing module
    from typing import Any, Callable, Iterable, Iterator, Optional, Sequence  # noqa: F401
except ImportError:  # pragma: no cover - Python 2.7
    pass

# @block       sse.parse
# @summary     Reads a text/event-stream response as it arrives: splits lines on CRLF, LF or CR (also across chunks), collects event, data and id fields, dispatches on a blank line, drops an unfinished event at the end, and decodes each event's data (JSON for a typed stream, text for a string stream).
# @versions    >=2.7
# @source      [1] https://html.spec.whatwg.org/multipage/server-sent-events.html
# @quote       [1] "Event streams in this format must always be encoded as UTF-8."
# @quote       [1] "Once the end of the file is reached, any pending data must be discarded."
# @quote       [1] "If value starts with a U+0020 SPACE"
# @source      [2] https://docs.python.org/3/library/codecs.html#codecs.getincrementaldecoder
# @quote       [2] "Look up the codec for the given encoding and return its incremental decoder class or factory function."
# @retrieved   2026-12-06
# @tests       tests/test_sse.py
# @requirement SDKL-SSE-001

_LINE_END = re.compile(r"\r\n|\r|\n")


class ServerSentEvent(Record):
    """One server-sent event: event (its type, "message" unless the server named one), id (the last event ID) and data."""

    _fields = ("event", "id", "data")


class _Parser(object):
    def __init__(self):
        # type: () -> None
        self.type = ""
        self.data = ""
        self.last_id = ""

    def line(self, text):
        # type: (str) -> Optional[ServerSentEvent]
        if text == "":
            if self.data == "":
                self.type = ""
                return None
            data = self.data[:-1] if self.data.endswith("\n") else self.data
            event = ServerSentEvent(self.type or "message", self.last_id, data)
            self.type, self.data = "", ""
            return event
        if text.startswith(":"):
            return None
        field, colon, value = text.partition(":")
        if colon and value.startswith(" "):
            value = value[1:]
        if field == "event":
            self.type = value
        elif field == "data":
            self.data += value + "\n"
        elif field == "id" and "\0" not in value:
            self.last_id = value
        return None


def parse_events(chunks):
    # type: (Iterable[bytes]) -> Iterator[ServerSentEvent]
    """Parses the WHATWG event-stream format; yields each event as soon as its blank line arrives."""
    decoder = codecs.getincrementaldecoder("utf-8")("replace")
    parser = _Parser()
    buffer = ""
    first = True
    final = False
    chunks = iter(chunks)
    while not final:
        chunk = next(chunks, None)
        final = chunk is None
        buffer += decoder.decode(chunk or b"", final)
        if first and buffer:
            # One leading byte order mark is not part of the stream.
            buffer = buffer[1:] if buffer.startswith("\ufeff") else buffer
            first = False
        while True:
            match = _LINE_END.search(buffer)
            # A CR at the end of what has arrived may be the first half of a CRLF.
            if match is None or (match.group() == "\r" and match.end() == len(buffer) and not final):
                break
            event = parser.line(buffer[: match.start()])
            buffer = buffer[match.end():]
            if event is not None:
                yield event


def decode_events(events, decode):
    # type: (Iterable[ServerSentEvent], Optional[Callable[[Any, str], Any]]) -> Iterator[ServerSentEvent]
    """Events whose data is read with the decoder after parsing it as JSON, or kept as text when there is no decoder."""
    for event in events:
        if decode is None:
            yield event
            continue
        try:
            value = json_loads(event.data)
        except ValueError as error:
            raise_from(DecodeError("$", "the event data is not JSON: " + message_of(error)), error)
        yield ServerSentEvent(event.event, event.id, decode(value, "$"))


def encode_events(events):
    # type: (Sequence[ServerSentEvent]) -> bytes
    """Writes events in the event-stream format (mocks and tests); data that is not text is written as JSON."""
    out = []
    for event in events:
        data = event.data if isinstance(event.data, type("")) else encode_json(event.data).decode("utf-8")
        lines = ([] if event.event == "message" else ["event: " + event.event]) + ([] if event.id == "" else ["id: " + event.id])
        lines += ["data: " + line for line in _LINE_END.split(data)]
        out.append("\n".join(lines) + "\n\n")
    return "".join(out).encode("utf-8")
# @end
