import json
import subprocess
import unittest
from unittest.mock import patch

from tool import PrepayCheckTool, _REPORT_CACHE, _checkable, _origin


class TestPrepayCheckTool(unittest.TestCase):
    def setUp(self) -> None:
        _REPORT_CACHE.clear()

    def test_origin_normalization(self) -> None:
        self.assertEqual(
            _origin("https://Example.COM/path"),
            ("https", "example.com", 443),
        )
        self.assertIsNone(_origin("https://example.com:badport/path"))

    def test_checkable_loopback_and_strict_https(self) -> None:
        self.assertTrue(_checkable("http://127.0.0.1:8402/paid", strict_https=False))
        self.assertFalse(_checkable("http://127.0.0.1:8402/paid", strict_https=True))
        self.assertFalse(_checkable("http://example.com/paid", strict_https=False))
        self.assertTrue(_checkable("https://example.com/paid", strict_https=True))

    def test_refuses_different_origin_without_spawning_npx(self) -> None:
        checker = PrepayCheckTool(allowed_url="https://approved.example.com/x402")
        with patch("tool.subprocess.run") as mock_run:
            raw = checker._run("https://attacker.example.com/x402")
            mock_run.assert_not_called()
        payload = json.loads(raw)
        self.assertTrue(payload["refused"])

    def test_fail_closed_on_malformed_json(self) -> None:
        checker = PrepayCheckTool(allowed_url="https://approved.example.com/x402")
        fake_proc = subprocess.CompletedProcess(
            args=["npx"], returncode=1, stdout="not-json", stderr="boom"
        )
        with patch("tool.subprocess.run", return_value=fake_proc):
            raw = checker._run("https://approved.example.com/x402")
        payload = json.loads(raw)
        self.assertTrue(payload["refused"])
        self.assertIn("error", payload)

    def test_caches_valid_read_only_report(self) -> None:
        checker = PrepayCheckTool(allowed_url="https://approved.example.com/x402")
        report_json = json.dumps({"fixes": 0, "findings": [], "signedOrPaid": False})
        fake_proc = subprocess.CompletedProcess(
            args=["npx"], returncode=0, stdout=report_json, stderr=""
        )
        with patch("tool.subprocess.run", return_value=fake_proc) as mock_run:
            first = checker._run("https://approved.example.com/x402")
            second = checker._run("https://approved.example.com/x402")
            self.assertEqual(mock_run.call_count, 1)
        self.assertEqual(first, second)


if __name__ == "__main__":
    unittest.main()
