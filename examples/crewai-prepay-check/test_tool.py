"""Regression tests for the hardened CrewAI pre-pay check (issue #25).

No network, no npx: `subprocess.run` is mocked and the cache is an
in-process dict that each test clears.
"""

import json
import os
import sys
import tempfile
import types
import unittest
from unittest import mock

# --- stub optional imports so the module can be imported without crewai ----
if "crewai" not in sys.modules:
    crew = types.ModuleType("crewai")
    tools = types.ModuleType("crewai.tools")

    class _BaseTool:  # minimal stand-in
        def __init__(self, **kwargs):
            for k, v in kwargs.items():
                setattr(self, k, v)

    tools.BaseTool = _BaseTool
    crew.tools = tools
    sys.modules["crewai"] = crew
    sys.modules["crewai.tools"] = tools

try:
    import pydantic  # noqa: F401
except ImportError:  # pragma: no cover
    pd = types.ModuleType("pydantic")

    class _BaseModel:
        pass

    def _Field(*args, **kwargs):
        return None

    pd.BaseModel = _BaseModel
    pd.Field = _Field
    sys.modules["pydantic"] = pd

# cache is in-process only; nothing to isolate on disk

import tool  # noqa: E402


class FakeProc:
    def __init__(self, stdout="", stderr="", returncode=0):
        self.stdout = stdout
        self.stderr = stderr
        self.returncode = returncode


def report(**kw):
    fixes = kw.get("fixes", 0)
    base = {"fixes": 0, "findings": [], "signedOrPaid": False}
    base.update(kw)
    # the pinned CLI exits 0 for zero fixes and 1 when findings need fixing
    return FakeProc(stdout=json.dumps(base), returncode=0 if fixes == 0 else 1)


class TestStrictValidation(unittest.TestCase):
    def test_plain_http_off_loopback_is_refused(self):
        out = tool.run_check("http://example.com/pay", allowed_url="http://example.com/pay")
        self.assertEqual(out["verdict"], "refused")
        self.assertEqual(out["exitHint"], 2)
        self.assertTrue(out["refused"])

    def test_loopback_http_is_allowed(self):
        with mock.patch("tool.subprocess.run", return_value=report()):
            out = tool.run_check("http://127.0.0.1:8080/pay", allowed_url="http://127.0.0.1:8080/pay")
        self.assertEqual(out["verdict"], "payable")

    def test_other_origin_is_refused(self):
        with mock.patch("tool.subprocess.run") as run:
            out = tool.run_check("https://evil.example/pay", allowed_url="https://good.example/pay")
        self.assertEqual(out["verdict"], "refused")
        run.assert_not_called()


class TestVerdicts(unittest.TestCase):
    def test_payable_when_no_fixes(self):
        with mock.patch("tool.subprocess.run", return_value=report(fixes=0)):
            out = tool.run_check("https://a.example/pay", allowed_url="https://a.example/pay")
        self.assertEqual(out["verdict"], "payable")
        self.assertEqual(out["exitHint"], 0)

    def test_will_not_pay_when_fixes(self):
        with mock.patch("tool.subprocess.run", return_value=report(fixes=2)):
            out = tool.run_check("https://b.example/pay", allowed_url="https://b.example/pay")
        self.assertEqual(out["verdict"], "will-not-pay")
        self.assertEqual(out["exitHint"], 1)

    def test_exit_code_mismatch_is_refused(self):
        # nonzero exit but "fixes: 0" -> the two signals disagree, fail closed
        bad = FakeProc(stdout=json.dumps({"fixes": 0, "findings": [], "signedOrPaid": False}), returncode=1)
        with mock.patch("tool.subprocess.run", return_value=bad):
            out = tool.run_check("https://j.example/pay", allowed_url="https://j.example/pay")
        self.assertEqual(out["verdict"], "refused")
        self.assertEqual(out["exitHint"], 2)

        # exit 0 but findings need fixing -> also refuse
        bad2 = FakeProc(stdout=json.dumps({"fixes": 3, "findings": [], "signedOrPaid": False}), returncode=0)
        with mock.patch("tool.subprocess.run", return_value=bad2):
            out = tool.run_check("https://k.example/pay", allowed_url="https://k.example/pay")
        self.assertEqual(out["verdict"], "refused")

    def test_fail_closed_on_invalid_json(self):
        with mock.patch("tool.subprocess.run", return_value=FakeProc(stdout="not json")):
            out = tool.run_check("https://c.example/pay", allowed_url="https://c.example/pay")
        self.assertEqual(out["verdict"], "refused")
        self.assertEqual(out["exitHint"], 2)

    def test_fail_closed_on_missing_fixes(self):
        with mock.patch("tool.subprocess.run", return_value=FakeProc(stdout=json.dumps({"findings": []}))):
            out = tool.run_check("https://d.example/pay", allowed_url="https://d.example/pay")
        self.assertEqual(out["verdict"], "refused")

    def test_fail_closed_when_npx_missing(self):
        with mock.patch("tool.subprocess.run", side_effect=FileNotFoundError()):
            out = tool.run_check("https://e.example/pay", allowed_url="https://e.example/pay")
        self.assertEqual(out["verdict"], "refused")


class TestCache(unittest.TestCase):
    def setUp(self):
        tool._CACHE.clear()

    def test_second_check_uses_cache(self):
        with mock.patch("tool.subprocess.run", return_value=report()) as run:
            first = tool.run_check("https://f.example/pay", allowed_url="https://f.example/pay")
            second = tool.run_check("https://f.example/pay", allowed_url="https://f.example/pay")
        self.assertEqual(first["verdict"], "payable")
        self.assertTrue(second.get("cached"))
        self.assertEqual(run.call_count, 1)

    def test_expired_cache_is_ignored(self):
        with mock.patch("tool.subprocess.run", return_value=report()) as run:
            tool.run_check("https://g.example/pay", allowed_url="https://g.example/pay")
            at, rep = tool._CACHE["https://g.example/pay"]
            tool._CACHE["https://g.example/pay"] = (at - tool.CACHE_TTL_SECONDS - 5, rep)
            tool.run_check("https://g.example/pay", allowed_url="https://g.example/pay")
        self.assertEqual(run.call_count, 2)

    def test_fresh_refused_invalidates_cached_verdict(self):
        payable = report()  # exit 0, fixes 0 -> payable, gets cached
        mismatched = FakeProc(
            stdout=json.dumps({"fixes": 0, "findings": [], "signedOrPaid": False}),
            returncode=1,  # inconsistent -> refused
        )
        with mock.patch("tool.subprocess.run", side_effect=[payable, mismatched, mismatched]) as run:
            first = tool.run_check("https://l.example/pay", allowed_url="https://l.example/pay")
            fresh = tool.run_check("https://l.example/pay", allowed_url="https://l.example/pay", use_cache=False)
            again = tool.run_check("https://l.example/pay", allowed_url="https://l.example/pay")
        self.assertEqual(first["verdict"], "payable")
        self.assertEqual(fresh["verdict"], "refused")
        # the stale "payable" entry must be gone: the third call re-runs the check
        self.assertNotIn("https://l.example/pay", tool._CACHE)
        self.assertEqual(again["verdict"], "refused")
        self.assertEqual(run.call_count, 3)

    def test_forced_check_timeout_drops_cached_verdict(self):
        payable = report()
        import subprocess as _sp

        with mock.patch("tool.subprocess.run", side_effect=[payable, _sp.TimeoutExpired("npx", 1), payable]) as run:
            first = tool.run_check("https://m.example/pay", allowed_url="https://m.example/pay")
            timed_out = tool.run_check("https://m.example/pay", allowed_url="https://m.example/pay", use_cache=False)
            again = tool.run_check("https://m.example/pay", allowed_url="https://m.example/pay")
        self.assertEqual(first["verdict"], "payable")
        self.assertEqual(timed_out["verdict"], "refused")
        # the stale entry was dropped before the forced check ran, so this re-runs
        self.assertEqual(again["verdict"], "payable")
        self.assertEqual(run.call_count, 3)

    def test_cache_can_be_disabled(self):
        with mock.patch("tool.subprocess.run", return_value=report()) as run:
            tool.run_check("https://h.example/pay", allowed_url="https://h.example/pay", use_cache=False)
            out = tool.run_check("https://h.example/pay", allowed_url="https://h.example/pay", use_cache=False)
        self.assertFalse(out.get("cached", False))
        self.assertEqual(run.call_count, 2)


class TestCheckOnly(unittest.TestCase):
    def test_check_only_returns_json(self):
        with mock.patch("tool.subprocess.run", return_value=report()):
            out = json.loads(tool.check_only("https://i.example/pay"))
        self.assertEqual(out["verdict"], "payable")
        self.assertIn("exitHint", out)


if __name__ == "__main__":
    unittest.main()
