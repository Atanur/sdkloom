# @requirement SDKL-WAIT-001
from __future__ import absolute_import, division, unicode_literals

import unittest

import support  # noqa: E402,F401 - puts the kit on the path

from sdkloom_runtime.testing import FakeClock  # noqa: E402
from sdkloom_runtime.wait import WaitTimeoutError, wait_until  # noqa: E402


class WaitUntilTest(unittest.TestCase):
    def test_polls_on_the_clock_until_done_and_returns_a_done_result_without_polling(self):
        clock = FakeClock()
        states = ["running", "running", "done"]
        polled = []

        def poll(current):
            status = states.pop(0)
            polled.append(status)
            return {"status": status}

        def never(current):
            raise AssertionError("polled")

        result = wait_until({"status": "pending"}, poll, lambda current: current["status"] == "done", clock, 500, 10000)
        immediate = wait_until({"status": "done"}, never, lambda current: current["status"] == "done", clock, 500, 10000)

        self.assertEqual((result, polled, clock.now()), ({"status": "done"}, ["running", "running", "done"], 1500))
        self.assertEqual(immediate, {"status": "done"})

    def test_raises_wait_timeout_error_keeping_the_last_result(self):
        clock = FakeClock()
        count = [0]

        def poll(current):
            count[0] += 1
            return {"status": "running %d" % count[0]}

        with self.assertRaises(WaitTimeoutError) as raised:
            wait_until({"status": "pending"}, poll, lambda current: False, clock, 400, 1000)
        self.assertEqual((raised.exception.last, raised.exception.name, clock.now()), ({"status": "running 2"}, "WaitTimeoutError", 800))


if __name__ == "__main__":
    unittest.main()
