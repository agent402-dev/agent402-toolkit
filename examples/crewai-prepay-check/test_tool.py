"""Regression tests for the CrewAI pre-pay check tool (tool.py).

These tests mock `subprocess.run` so no network, Node, or npx is required.
They cover: origin gating, URL checkability, deterministic verdicts,
caching behaviour, check_only mode, and fail-closed on malformed reports.
"""

import json
import sys
import time
import types
from unittest.mock import patch, MagicMock

sys.path.insert(0, __import__("os").path.dirname(__file__))

# Inject a minimal crewai.tools stub so `from crewai.tools import BaseTool`
# succeeds without installing the crewai package.
_crewai = types.ModuleType("crewai")
_crewai_tools = types.ModuleType("crewai.tools")


class _BaseTool:
    name: str = ""
    description: str = ""
    args_schema = None

    def _run(self, *args, **kwargs):
        raise NotImplementedError


_crewai_tools.BaseTool = _BaseTool
sys.modules["crewai"] = _crewai
sys.modules["crewai.tools"] = _crewai_tools

from tool import PrepayCheckTool, _verdict, _checkable, _origin, CHECK_CACHE_TTL_SECONDS


def make_tool(allowed_url: str = "https://example.com/x402", check_only: bool = False) -> PrepayCheckTool:
    tool = PrepayCheckTool()
    tool.allowed_url = allowed_url
    tool.check_only = check_only
    tool._cache.clear()
    return tool


# ── _origin ────────────────────────────────────────────────────────────

def test_origin_https():
    assert _origin("https://example.com/x402") == ("https", "example.com", 443)


def test_origin_http_loopback():
    assert _origin("http://127.0.0.1:8402/paid") == ("http", "127.0.0.1", 8402)


def test_origin_bad_port():
    assert _origin("https://example.com:99999/x") is None


# ── _checkable ─────────────────────────────────────────────────────────

def test_checkable_https():
    assert _checkable("https://example.com/x402") is True


def test_checkable_http_loopback():
    assert _checkable("http://127.0.0.1:8402/paid") is True


def test_checkable_http_non_loopback_refused():
    assert _checkable("http://evil.com/x402") is False


def test_checkable_no_host():
    assert _checkable("https://") is False


# ── _verdict ───────────────────────────────────────────────────────────

def test_verdict_payable():
    assert _verdict({"fixes": 0, "findings": []}) == "payable: fixes == 0, endpoint is payable as listed"


def test_verdict_fixes_gt_zero():
    v = _verdict({"fixes": 2, "findings": [{"message": "bad header"}, {"message": "stale nonce"}]})
    assert v.startswith("will-not-pay: 2 issue(s) found")
    assert "bad header" in v
    assert "stale nonce" in v


def test_verdict_refused():
    v = _verdict({"refused": True, "reason": "origin mismatch"})
    assert v.startswith("will-not-pay: check refused")


def test_verdict_error():
    v = _verdict({"error": "npx not found"})
    assert v.startswith("will-not-pay: check errored")


def test_verdict_missing_fixes():
    v = _verdict({"findings": []})
    assert "malformed report" in v and "no 'fixes' field" in v


def test_verdict_non_int_fixes():
    v = _verdict({"fixes": "zero"})
    assert "malformed report" in v and "not int" in v


# ── origin gating in _run ─────────────────────────────────────────────

def test_run_refused_wrong_origin():
    tool = make_tool("https://example.com/x402")
    result = json.loads(tool._run("https://other.com/x402"))
    assert result["refused"] is True
    assert "same scheme, host and port" in result["reason"]


def test_run_refused_no_allowed_url():
    tool = make_tool("")
    result = json.loads(tool._run("https://example.com/x402"))
    assert result["refused"] is True


# ── URL checkability in _run ──────────────────────────────────────────

def test_run_refused_http_non_loopback():
    tool = make_tool("http://evil.com/x402")
    result = json.loads(tool._run("http://evil.com/x402"))
    assert result["refused"] is True


# ── check_only mode ────────────────────────────────────────────────────

def test_check_only_returns_verdict():
    tool = make_tool(check_only=True)
    fake_proc = MagicMock()
    fake_proc.stdout = json.dumps({"fixes": 0, "findings": [], "signedOrPaid": False})
    with patch("tool.subprocess.run", return_value=fake_proc):
        result = json.loads(tool._run("https://example.com/x402"))
    assert "verdict" in result
    assert result["verdict"] == "payable: fixes == 0, endpoint is payable as listed"
    assert result["report"]["fixes"] == 0


# ── caching ────────────────────────────────────────────────────────────

def test_run_caches_and_returns_cached():
    tool = make_tool()
    fake_proc = MagicMock()
    fake_proc.stdout = json.dumps({"fixes": 0, "findings": []})
    call_count = 0

    def fake_run(*args, **kwargs):
        nonlocal call_count
        call_count += 1
        return fake_proc

    with patch("tool.subprocess.run", side_effect=fake_run):
        r1 = json.loads(tool._run("https://example.com/x402"))
        r2 = json.loads(tool._run("https://example.com/x402"))
    assert call_count == 1, f"expected 1 npx call, got {call_count}"
    assert r1["report"]["cached"] is False
    assert r2["report"]["cached"] is True


def test_run_cache_expires_after_ttl():
    tool = make_tool()
    fake_proc = MagicMock()
    fake_proc.stdout = json.dumps({"fixes": 0, "findings": []})
    with patch("tool.subprocess.run", return_value=fake_proc):
        json.loads(tool._run("https://example.com/x402"))
    url = "https://example.com/x402"
    ts, _ = tool._cache[url]
    tool._cache[url] = (ts - CHECK_CACHE_TTL_SECONDS - 1, tool._cache[url][1])
    call_count = 0

    def fake_run2(*args, **kwargs):
        nonlocal call_count
        call_count += 1
        return fake_proc

    with patch("tool.subprocess.run", side_effect=fake_run2):
        json.loads(tool._run("https://example.com/x402"))
    assert call_count == 1, f"expected re-fetch after TTL expiry, got {call_count}"


# ── fail closed on malformed reports ──────────────────────────────────

def test_run_fail_closed_missing_fixes():
    tool = make_tool()
    fake_proc = MagicMock()
    fake_proc.stdout = json.dumps({"signedOrPaid": False})
    with patch("tool.subprocess.run", return_value=fake_proc):
        result = json.loads(tool._run("https://example.com/x402"))
    assert "error" in result
    assert "fixes" in result["error"]


def test_run_fail_closed_non_dict():
    tool = make_tool()
    fake_proc = MagicMock()
    fake_proc.stdout = "[1, 2, 3]"
    with patch("tool.subprocess.run", return_value=fake_proc):
        result = json.loads(tool._run("https://example.com/x402"))
    assert "error" in result


# ── subprocess errors ──────────────────────────────────────────────────

def test_run_npx_not_found():
    tool = make_tool()
    with patch("tool.subprocess.run", side_effect=FileNotFoundError("npx")):
        result = json.loads(tool._run("https://example.com/x402"))
    assert "error" in result
    assert "npx" in result["error"].lower()


def test_run_timeout():
    tool = make_tool()
    from subprocess import TimeoutExpired
    with patch("tool.subprocess.run", side_effect=TimeoutExpired("npx", 120)):
        result = json.loads(tool._run("https://example.com/x402"))
    assert "error" in result
    assert "timed out" in result["error"]


if __name__ == "__main__":
    import traceback

    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_")]
    passed = failed = 0
    for t in tests:
        try:
            t()
            passed += 1
            print(f"PASS {t.__name__}")
        except Exception:
            failed += 1
            print(f"FAIL {t.__name__}")
            traceback.print_exc()
    print(f"\n{passed} passed, {failed} failed")
    sys.exit(1 if failed else 0)