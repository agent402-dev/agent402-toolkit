"""Regression tests for the hardened CrewAI pre-pay check (issue #25).

No network, no npx: `subprocess.run` is mocked and the cache file is
redirected to a temporary path.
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
    base = {"fixes": 0, "findings": [], "signedOrPaid": False}
    base.update(kw)
    return FakeProc(stdout=json.dumps(base))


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
