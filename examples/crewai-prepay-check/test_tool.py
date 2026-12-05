"""The tool refuses non-https URLs without starting the CLI (no LLM key needed).

Run: python -m unittest test_tool.py
"""

import unittest
from unittest import mock

import tool


class RefuseBeforeCheck(unittest.TestCase):
    def test_refused_urls_never_start_npx(self) -> None:
        with mock.patch.object(tool.subprocess, "run") as run:
            for url in ["http://example.com/paid", "ftp://example.com/x", "not a url", "https://"]:
                report = tool.run_check402(url)
                self.assertGreater(report["fixes"], 0, url)
                self.assertFalse(report["signedOrPaid"])
            run.assert_not_called()

    def test_https_and_local_http_run_the_cli(self) -> None:
        done = mock.Mock(stdout='{"fixes": 0, "findings": [], "signedOrPaid": false}', stderr="")
        with mock.patch.object(tool.subprocess, "run", return_value=done) as run:
            for url in ["https://api.example.com/paid", "http://127.0.0.1:4021/paid"]:
                self.assertEqual(tool.run_check402(url)["fixes"], 0)
        commands = [call.args[0] for call in run.call_args_list]
        self.assertEqual(commands[0], ["npx", "-y", tool.PAY_SERVER, "check", "https://api.example.com/paid", "--json"])
        self.assertEqual(len(commands), 2)


if __name__ == "__main__":
    unittest.main()
