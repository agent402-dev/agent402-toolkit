"""Regression tests for the hardened x402 pre-pay check tool (issue #24).

These tests mock `subprocess.run` so no network, Node, or npx is needed.
They cover:

1. Strict HTTPS validation — non-loopback http is refused before npx starts.
2. Origin binding — a URL on a different origin is refused.
3. Cache — a second call to the same URL returns the cached report.
4. Fail closed — malformed or incomplete CLI output returns refused.
5. Deterministic verdict — exitHint maps fixes to 0/1/2 correctly.
6. Check-only mode — tool returns machine-readable JSON without an agent.
"""

import json
import os
import sys
import unittest
from unittest.mock import patch, MagicMock

# Add the example directory to the path so we can import tool
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import tool  # noqa: E402


class TestStrictHttpsValidation(unittest.TestCase):
    """http on non-loopback hosts must be refused."""

    def test_http_non_loopback_refused(self):
        t = tool.PrepayCheckTool()
        t.allowed_url = "https://example.com/x402"
        result = json.loads(t._run("http://evil.com/x402"))
        self.assertEqual(result["verdict"], "refused")
        self.assertEqual(result["exitHint"], 2)
        self.assertTrue(result["refused"])
        self.assertIn("Only https", result["reason"])

    def test_https_always_allowed(self):
        t = tool.PrepayCheckTool()
        t.allowed_url = "https://example.com/x402"
        # Mock subprocess to avoid real npx
        with patch.object(tool.subprocess, "run") as mock_run:
            mock_run.return_value = MagicMock(
                stdout=json.dumps({"fixes": 0, "findings": [], "signedOrPaid": False}),
                stderr="",
            )
            result = json.loads(t._run("https://example.com/x402"))
        self.assertEqual(result["verdict"], "payable")
        self.assertEqual(result["exitHint"], 0)

    def test_http_loopback_allowed(self):
        t = tool.PrepayCheckTool()
        t.allowed_url = "http://127.0.0.1:8402/paid"
        with patch.object(tool.subprocess, "run") as mock_run:
            mock_run.return_value = MagicMock(
                stdout=json.dumps({"fixes": 0, "findings": [], "signedOrPaid": False}),
                stderr="",
            )
            result = json.loads(t._run("http://127.0.0.1:8402/paid"))
        self.assertEqual(result["verdict"], "payable")
        self.assertEqual(result["exitHint"], 0)


class TestOriginBinding(unittest.TestCase):
    """A different origin must be refused even if the URL itself is valid."""

    def test_different_host_refused(self):
        t = tool.PrepayCheckTool()
        t.allowed_url = "https://example.com/x402"
        result = json.loads(t._run("https://other.com/x402"))
        self.assertEqual(result["verdict"], "refused")
        self.assertEqual(result["exitHint"], 2)

    def test_different_port_refused(self):
        t = tool.PrepayCheckTool()
        t.allowed_url = "https://example.com:443/x402"
        result = json.loads(t._run("https://example.com:8443/x402"))
        self.assertEqual(result["verdict"], "refused")
        self.assertEqual(result["exitHint"], 2)

    def test_different_scheme_refused(self):
        t = tool.PrepayCheckTool()
        t.allowed_url = "https://example.com/x402"
        result = json.loads(t._run("http://127.0.0.1/x402"))
        self.assertEqual(result["verdict"], "refused")
        self.assertEqual(result["exitHint"], 2)


class TestFailClosed(unittest.TestCase):
    """Malformed or incomplete CLI output must cause a refused verdict."""

    def test_invalid_json_refused(self):
        t = tool.PrepayCheckTool()
        t.allowed_url = "https://example.com/x402"
        with patch.object(tool.subprocess, "run") as mock_run:
            mock_run.return_value = MagicMock(stdout="not json at all", stderr="")
            result = json.loads(t._run("https://example.com/x402"))
        self.assertEqual(result["verdict"], "refused")
        self.assertEqual(result["exitHint"], 2)
        self.assertIn("no JSON report", result.get("error", ""))

    def test_missing_required_keys_refused(self):
        t = tool.PrepayCheckTool()
        t.allowed_url = "https://example.com/x402"
        with patch.object(tool.subprocess, "run") as mock_run:
            mock_run.return_value = MagicMock(
                stdout=json.dumps({"fixes": 0}),  # missing findings, signedOrPaid
                stderr="",
            )
            result = json.loads(t._run("https://example.com/x402"))
        self.assertEqual(result["verdict"], "refused")
        self.assertEqual(result["exitHint"], 2)
        self.assertIn("missing required fields", result.get("error", ""))

    def test_non_dict_report_refused(self):
        t = tool.PrepayCheckTool()
        t.allowed_url = "https://example.com/x402"
        with patch.object(tool.subprocess, "run") as mock_run:
            mock_run.return_value = MagicMock(stdout=json.dumps([1, 2, 3]), stderr="")
            result = json.loads(t._run("https://example.com/x402"))
        self.assertEqual(result["verdict"], "refused")
        self.assertEqual(result["exitHint"], 2)


class TestDeterministicVerdict(unittest.TestCase):
    """The verdict field must map fixes count to 0/1/2 exitHint."""

    def test_fixes_zero_is_payable(self):
        t = tool.PrepayCheckTool()
        t.allowed_url = "https://example.com/x402"
        with patch.object(tool.subprocess, "run") as mock_run:
            mock_run.return_value = MagicMock(
                stdout=json.dumps({"fixes": 0, "findings": [], "signedOrPaid": False}),
                stderr="",
            )
            result = json.loads(t._run("https://example.com/x402"))
        self.assertEqual(result["verdict"], "payable")
        self.assertEqual(result["exitHint"], 0)

    def test_fixes_positive_is_will_not_pay(self):
        t = tool.PrepayCheckTool()
        t.allowed_url = "https://example.com/x402"
        with patch.object(tool.subprocess, "run") as mock_run:
            mock_run.return_value = MagicMock(
                stdout=json.dumps({
                    "fixes": 2,
                    "findings": [{"level": "error", "code": "BAD-HEADER", "message": "broken"}],
                    "signedOrPaid": False,
                }),
                stderr="",
            )
            result = json.loads(t._run("https://example.com/x402"))
        self.assertEqual(result["verdict"], "will-not-pay")
        self.assertEqual(result["exitHint"], 1)

    def test_fixes_non_integer_is_refused(self):
        t = tool.PrepayCheckTool()
        t.allowed_url = "https://example.com/x402"
        with patch.object(tool.subprocess, "run") as mock_run:
            mock_run.return_value = MagicMock(
                stdout=json.dumps({"fixes": "zero", "findings": [], "signedOrPaid": False}),
                stderr="",
            )
            result = json.loads(t._run("https://example.com/x402"))
        self.assertEqual(result["verdict"], "refused")
        self.assertEqual(result["exitHint"], 2)


class TestCaching(unittest.TestCase):
    """Repeated checks of the same URL within TTL reuse the cached report."""

    def setUp(self):
        # Clear cache before each test
        if tool.CACHE_FILE.exists():
            tool.CACHE_FILE.unlink()

    def tearDown(self):
        if tool.CACHE_FILE.exists():
            tool.CACHE_FILE.unlink()

    def test_second_call_uses_cache(self):
        t = tool.PrepayCheckTool()
        t.allowed_url = "https://example.com/x402"

        call_count = 0

        def fake_run(*args, **kwargs):
            nonlocal call_count
            call_count += 1
            return MagicMock(
                stdout=json.dumps({"fixes": 0, "findings": [], "signedOrPaid": False}),
                stderr="",
            )

        with patch.object(tool.subprocess, "run", side_effect=fake_run):
            result1 = json.loads(t._run("https://example.com/x402"))
            result2 = json.loads(t._run("https://example.com/x402"))

        self.assertEqual(call_count, 1)  # npx launched only once
        self.assertFalse(result1.get("cached"))
        self.assertTrue(result2.get("cached"))
        self.assertEqual(result1["verdict"], result2["verdict"])


class TestCheckOnlyMode(unittest.TestCase):
    """check_only=True must return machine-readable JSON without an agent."""

    def test_check_only_returns_verdict(self):
        t = tool.PrepayCheckTool()
        t.allowed_url = "https://example.com/x402"
        t.check_only = True

        with patch.object(tool.subprocess, "run") as mock_run:
            mock_run.return_value = MagicMock(
                stdout=json.dumps({"fixes": 1, "findings": [], "signedOrPaid": False}),
                stderr="",
            )
            result = json.loads(t._run("https://example.com/x402", check_only=True))

        self.assertIn("verdict", result)
        self.assertIn("exitHint", result)
        self.assertEqual(result["verdict"], "will-not-pay")
        self.assertEqual(result["exitHint"], 1)


class TestNpxMissing(unittest.TestCase):
    """When npx is not available, the tool must refuse, not crash."""

    def test_npx_not_found_refused(self):
        t = tool.PrepayCheckTool()
        t.allowed_url = "https://example.com/x402"
        with patch.object(tool.subprocess, "run") as mock_run:
            mock_run.side_effect = FileNotFoundError("npx not found")
            result = json.loads(t._run("https://example.com/x402"))
        self.assertEqual(result["verdict"], "refused")
        self.assertEqual(result["exitHint"], 2)
        self.assertIn("npx not found", result.get("error", ""))


if __name__ == "__main__":
    unittest.main()
