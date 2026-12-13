"""Regression tests for tool.py (the x402 pre-pay check).

Run from a clean checkout — no third-party packages, no network, no
npx, no disk state:

    python -m unittest test_tool -v

The subprocess that runs the pay-server CLI is mocked in every test,
so the suite depends on nothing but the Python standard library.
"""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import tool


def _report(fixes=0, **extra):
    payload = {"fixes": fixes, "signedOrPaid": False, "findings": []}
    payload.update(extra)
    return payload


def _proc(stdout, returncode=0, stderr=""):
    return SimpleNamespace(stdout=stdout, stderr=stderr, returncode=returncode)


class VerdictTests(unittest.TestCase):
    """verdict_for is the pay / do-not-pay gate: it must be fail-closed."""

    def test_clean_report_is_ok(self):
        self.assertEqual(tool.verdict_for(_report(0)), "ok")

    def test_report_with_fixes_is_fixes(self):
        self.assertEqual(tool.verdict_for(_report(2)), "fixes")

    def test_non_dict_payload_is_unknown(self):
        self.assertEqual(tool.verdict_for("fixes: 0"), "unknown")
        self.assertEqual(tool.verdict_for(None), "unknown")
        self.assertEqual(tool.verdict_for([0]), "unknown")

    def test_missing_fixes_is_unknown(self):
        self.assertEqual(tool.verdict_for({"signedOrPaid": False}), "unknown")

    def test_bool_fixes_is_unknown(self):
        # bool is an int subclass; True must not count as fixes == 1
        self.assertEqual(tool.verdict_for({"fixes": True}), "unknown")
        self.assertEqual(tool.verdict_for({"fixes": False}), "unknown")

    def test_negative_fixes_is_unknown(self):
        self.assertEqual(tool.verdict_for({"fixes": -1}), "unknown")

    def test_error_payload_is_unknown(self):
        self.assertEqual(tool.verdict_for({"error": "npx not found"}), "unknown")
        # an error field overrides even a clean fixes value
        self.assertEqual(tool.verdict_for({"fixes": 0, "error": "timeout"}), "unknown")

    def test_refused_payload_is_unknown(self):
        self.assertEqual(tool.verdict_for({"refused": True, "fixes": 0}), "unknown")


class RefusalTests(unittest.TestCase):
    """Refusals must happen before any subprocess is started."""

    def setUp(self):
        tool.clear_cache()

    def test_plain_http_refused_without_subprocess(self):
        with mock.patch.object(tool.subprocess, "run") as run:
            result = tool.check_only("http://example.com/paid")
        self.assertTrue(result["refused"])
        self.assertEqual(result["verdict"], "unknown")
        run.assert_not_called()

    def test_loopback_http_is_checkable(self):
        with mock.patch.object(tool.subprocess, "run", return_value=_proc(json.dumps(_report(1)))) as run:
            result = tool.check_only("http://127.0.0.1:8402/paid")
        self.assertFalse(result.get("refused", False))
        self.assertEqual(result["verdict"], "fixes")
        run.assert_called_once()

    def test_other_origin_refused_without_subprocess(self):
        with mock.patch.object(tool.subprocess, "run") as run:
            result = tool.check_only("https://evil.example/paid", allowed_url="https://example.com/paid")
        self.assertTrue(result["refused"])
        self.assertEqual(result["verdict"], "unknown")
        run.assert_not_called()

    def test_same_origin_other_path_is_allowed(self):
        with mock.patch.object(tool.subprocess, "run", return_value=_proc(json.dumps(_report()))) as run:
            result = tool.check_only("https://example.com/other", allowed_url="https://example.com/paid")
        self.assertFalse(result.get("refused", False))
        run.assert_called_once()

    def test_hostless_url_refused(self):
        result = tool.check_only("notaurl")
        self.assertTrue(result["refused"])
        self.assertEqual(result["verdict"], "unknown")


class CacheTests(unittest.TestCase):
    """The cache is in memory, TTL-bounded, and never holds bad results."""

    def setUp(self):
        tool.clear_cache()

    def _clean_run(self):
        return mock.patch.object(
            tool.subprocess, "run", return_value=_proc(json.dumps(_report())), returncode=0
        )

    def test_second_call_served_from_cache(self):
        url = "https://example.com/paid"
        with self._clean_run() as run:
            first = tool.check_only(url)
            second = tool.check_only(url)
        self.assertEqual(run.call_count, 1)
        self.assertFalse(first.get("cached", False))
        self.assertTrue(second["cached"])
        self.assertEqual(second["verdict"], "ok")

    def test_cache_expires_after_ttl(self):
        url = "https://example.com/paid"
        clock = [1000.0]
        with self._clean_run() as run, mock.patch.object(
            tool.time, "monotonic", side_effect=lambda: clock[0]
        ):
            tool.check_only(url)
            clock[0] += tool.CACHE_TTL_SECONDS + 1
            tool.check_only(url)
        self.assertEqual(run.call_count, 2)

    def test_error_results_are_not_cached(self):
        url = "https://example.com/paid"
        with mock.patch.object(tool.subprocess, "run", return_value=_proc("no json here")) as run:
            first = tool.check_only(url)
            second = tool.check_only(url)
        self.assertEqual(first["verdict"], "unknown")
        self.assertEqual(second["verdict"], "unknown")
        self.assertEqual(run.call_count, 2)  # retried, not served from cache

    def test_different_paths_are_cached_independently(self):
        with self._clean_run() as run:
            tool.check_only("https://example.com/a")
            tool.check_only("https://example.com/b")
        self.assertEqual(run.call_count, 2)


class DiskIsolationTests(unittest.TestCase):
    """A pay / do-not-pay check must not create or read any cache file."""

    def test_no_file_created_under_home(self):
        tool.clear_cache()
        with tempfile.TemporaryDirectory() as home:
            with mock.patch.dict(os.environ, {"HOME": home}):
                with mock.patch.object(
                    tool.subprocess, "run", return_value=_proc(json.dumps(_report()))
                ):
                    tool.check_only("https://example.com/paid")
            created = [p for p in Path(home).rglob("*") if p.is_file()]
        self.assertEqual(created, [])


class CliTests(unittest.TestCase):
    """--check-only maps verdicts to deterministic exit codes."""

    def setUp(self):
        tool.clear_cache()

    def _run_cli(self, stdout, returncode=0):
        return mock.patch.object(tool.subprocess, "run", return_value=_proc(stdout, returncode))

    def test_exit_zero_for_ok(self):
        with self._run_cli(json.dumps(_report(0))), mock.patch("sys.stdout"):
            self.assertEqual(tool.cli_check_only("https://example.com/paid"), 0)

    def test_exit_three_for_fixes(self):
        with self._run_cli(json.dumps(_report(2)), returncode=1), mock.patch("sys.stdout"):
            self.assertEqual(tool.cli_check_only("https://example.com/paid"), 3)

    def test_exit_one_for_malformed_report(self):
        with self._run_cli("this is not json"), mock.patch("sys.stdout"):
            self.assertEqual(tool.cli_check_only("https://example.com/paid"), 1)

    def test_exit_one_for_refused_url(self):
        with mock.patch("sys.stdout"):
            self.assertEqual(tool.cli_check_only("http://example.com/paid"), 1)


if __name__ == "__main__":
    unittest.main()
