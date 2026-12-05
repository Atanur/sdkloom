"""Shared by the kit's tests: the kit's src/ on the import path, and unittest names that differ on Python 2.7."""
from __future__ import absolute_import, division, unicode_literals

import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src"))

if not hasattr(unittest.TestCase, "assertRaisesRegex"):  # Python 2.7
    unittest.TestCase.assertRaisesRegex = unittest.TestCase.assertRaisesRegexp
    unittest.TestCase.assertRegex = unittest.TestCase.assertRegexpMatches

try:
    from http.server import BaseHTTPRequestHandler, HTTPServer
    from socketserver import ThreadingMixIn
except ImportError:  # Python 2.7
    from BaseHTTPServer import BaseHTTPRequestHandler, HTTPServer  # noqa: F401
    from SocketServer import ThreadingMixIn


class ThreadingHTTPServer(ThreadingMixIn, HTTPServer):
    """http.server.ThreadingHTTPServer, which needs Python 3.7."""

    daemon_threads = True

    def handle_error(self, request, client_address):
        """Quiet: some tests hang up on purpose."""
