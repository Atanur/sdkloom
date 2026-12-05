# -*- coding: utf-8 -*-
# @requirement SDKL-SSE-001
from __future__ import absolute_import, division, unicode_literals

import unittest

import support  # noqa: E402,F401 - puts the kit on the path

from sdkloom_runtime.models import DecodeError
from sdkloom_runtime.sse import ServerSentEvent, decode_events, encode_events, parse_events


def chunks(*parts):
    return [part.encode("utf-8") for part in parts]


class ParseEventsTest(unittest.TestCase):
    def test_types_multi_line_data_ids_that_carry_over_comments_and_every_line_ending(self):
        stream = "\uFEFF: comment\r\nevent: created\r\ndata: {\"a\":1}\r\nid: 7\r\n\r\ndata:first\ndata: second\n\nretry: 10\rdata:  spaced\r\r"
        self.assertEqual(
            list(parse_events(chunks(stream))),
            [ServerSentEvent("created", "7", '{"a":1}'), ServerSentEvent("message", "7", "first\nsecond"), ServerSentEvent("message", "7", " spaced")],
        )

    def test_lines_and_characters_split_across_chunks_and_an_unfinished_event_at_the_end(self):
        euro = "data: €\r\n\r\n".encode("utf-8")
        parts = [euro[:7], euro[7:10], euro[10:], b"data: dropped\n"]
        self.assertEqual(list(parse_events(parts)), [ServerSentEvent("message", "", "€")])

    def test_an_event_with_no_data_is_not_dispatched_and_a_field_without_a_colon_has_an_empty_value(self):
        self.assertEqual(
            list(parse_events(chunks("event: ping\n\ndata\n\nid\ndata: x\n\n"))),
            [ServerSentEvent("message", "", ""), ServerSentEvent("message", "", "x")],
        )

    def test_yields_an_event_before_the_stream_ends(self):
        def slow():
            yield b"data: one\n\n"
            raise AssertionError("read past the first event")

        self.assertEqual(next(parse_events(slow())).data, "one")

    def test_decodes_json_data_keeps_text_without_a_decoder_and_fails_on_data_that_is_not_json(self):
        typed = decode_events(parse_events(chunks('data: {"n": 2}\n\n')), lambda value, path: value["n"] * 10)
        text = decode_events(parse_events(chunks("data: plain\n\n")), None)
        self.assertEqual(list(typed), [ServerSentEvent("message", "", 20)])
        self.assertEqual(list(text), [ServerSentEvent("message", "", "plain")])
        with self.assertRaises(DecodeError) as raised:
            list(decode_events(parse_events(chunks("data: {nope\n\n")), lambda value, path: value))
        self.assertTrue(str(raised.exception).startswith("$: the event data is not JSON"))

    def test_encode_events_writes_what_parse_events_reads_back(self):
        events = [ServerSentEvent("created", "1", {"note": "two\nlines"}), ServerSentEvent("message", "", "first line\nsecond line")]
        self.assertEqual(
            list(parse_events([encode_events(events)])),
            [ServerSentEvent("created", "1", '{"note":"two\\nlines"}'), ServerSentEvent("message", "1", "first line\nsecond line")],
        )


if __name__ == "__main__":
    unittest.main()
