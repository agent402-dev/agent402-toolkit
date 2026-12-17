"""CrewAI tool: check an x402 paid endpoint before anything pays for it.

The tool runs `npx -y @agent402-dev/pay-server check <url> --json` and
returns the CLI's JSON report to the agent: how many things need fixing
(`fixes`), the per-item `findings` (including the price of each payment
option) and `signedOrPaid` (always false — the check sends one request
without a payment header; nothing is signed or paid, and no key is read).

Only https URLs are checked. Plain http is accepted on loopback hosts
(localhost, 127.0.0.1, ::1) so a local test server can be checked, the
same carve-out the CLI itself makes; any other http URL is refused
before the CLI is even started.

The tool is bound to the origin (scheme, host and port) the operator
approved: text from a seller's 402 answer cannot make the agent check a
different host or port. The CLI runs at an exact version and gets only
the environment npx needs, not the LLM keys of this process.

Every result carries a deterministic `verdict`:

- `"ok"` — the check ran and reported `fixes: 0`;
- `"fixes"` — the check ran and reported `fixes > 0`;
- `"unknown"` — refused, errored, or the CLI produced no parseable
  report. The verdict is fail-closed: anything that is not a clean
  report is `"unknown"`, never `"ok"`.

Check results are cached **in memory for the life of the process**
(default TTL: 5 minutes). Nothing is written to disk — a pay / do-not-
pay decision must not depend on a file any local process could edit.
Refused and unknown results are never cached, so a transient CLI error
does not stick around for a TTL.

`check_only(url)` is the public, framework-free entry point: it does
the same validation, caching and verdict as the CrewAI tool, so the
same code path is used by `main.py --check-only` and by the tests.
The module imports cleanly without crewai/pydantic installed, so
`--check-only` and the tests run on a bare Python 3.10+ interpreter.
"""

import json
import os
import subprocess
import tempfile
import time
from urllib.parse import urlparse

try:  # only the CrewAI class needs third-party packages; the core does not
    from crewai.tools import BaseTool
    from pydantic import BaseModel, Field
except ImportError:  # pragma: no cover - depends on environment
    BaseTool = None
    BaseModel = object
    Field = None

# Exact version: a later release is not run until this line is changed on purpose
PAY_SERVER_PACKAGE = "@agent402-dev/pay-server@0.15.6"
# Only what npx needs to run; LLM provider keys and other secrets stay out of the child process
CHILD_ENV_KEYS = ("PATH", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "SYSTEMROOT", "TEMP", "TMP", "TMPDIR",
                  # proxies, private registries and private CAs keep working
                  "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "no_proxy",
                  "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE")
CHILD_ENV_PREFIXES = ("npm_config_", "NPM_CONFIG_")
LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1"}
CHECK_TIMEOUT_SECONDS = 120

# In-memory cache: lives as long as the process, writes nothing to disk.
CACHE_TTL_SECONDS = 300.0
_CACHE: dict[str, tuple[float, dict]] = {}

# Exit codes for `main.py --check-only`
EXIT_OK = 0        # verdict ok: the endpoint is payable as listed
EXIT_FIXES = 3     # verdict fixes: the endpoint must not be paid
EXIT_UNKNOWN = 1   # verdict unknown: refused, errored, or no parseable report


def _origin(url: str) -> tuple[str, str, int | None] | None:
    try:
        parsed = urlparse(url)
        port = parsed.port or {"https": 443, "http": 80}.get(parsed.scheme)
    except ValueError:  # bad port such as :99999 or :abc
        return None
    return (parsed.scheme, (parsed.hostname or "").lower(), port)


def _checkable(url: str) -> bool:
    parsed = urlparse(url)
    if parsed.scheme == "https" and parsed.hostname:
        return True
    return parsed.scheme == "http" and (parsed.hostname or "") in LOOPBACK_HOSTS


def _cache_key(url: str) -> str:
    parsed = urlparse(url)
    scheme, host, port = _origin(url)
    path = parsed.path or "/"
    query = "?" + parsed.query if parsed.query else ""
    return f"{scheme}://{host}:{port}{path}{query}"


def clear_cache() -> None:
    """Drop all cached check results. Test hook; normally the cache lives
    as long as the process."""
    _CACHE.clear()


def _cache_get(key: str) -> dict | None:
    entry = _CACHE.get(key)
    if entry is None:
        return None
    stored_at, payload = entry
    if time.monotonic() - stored_at >= CACHE_TTL_SECONDS:
        _CACHE.pop(key, None)
        return None
    return payload


def _cache_put(key: str, payload: dict) -> None:
    _CACHE[key] = (time.monotonic(), payload)


def verdict_for(payload) -> str:
    """Deterministic pay / do-not-pay verdict for a check result.

    Fail-closed: only a dict with a non-negative integer `fixes` and no
    error/refusal produces `"ok"` or `"fixes"`; everything else —
    missing field, bool, negative, non-dict, error or refused — is
    `"unknown"`.
    """
    if not isinstance(payload, dict):
        return "unknown"
    if payload.get("refused") or payload.get("error"):
        return "unknown"
    fixes = payload.get("fixes")
    if isinstance(fixes, bool) or not isinstance(fixes, int) or fixes < 0:
        return "unknown"
    return "ok" if fixes == 0 else "fixes"


def _refused(url: str, reason: str) -> dict:
    return {"url": url, "refused": True, "reason": reason, "verdict": "unknown"}


_REFUSED_REASON_ORIGIN = (
    "This tool only checks the endpoint the operator gave "
    "(same scheme, host and port). The check was not "
    "started; nothing was requested, signed or paid."
)
_REFUSED_REASON_SCHEME = (
    "Only https URLs are checked (http is allowed on "
    "loopback for local testing). The check was not "
    "started; nothing was requested, signed or paid."
)


def _run_cli(url: str) -> dict:
    """Run the pay-server check once, bypassing the cache."""
    try:
        proc = subprocess.run(
            ["npx", "-y", PAY_SERVER_PACKAGE, "check", url, "--json"],
            capture_output=True,
            text=True,
            timeout=CHECK_TIMEOUT_SECONDS,
            # Run npx from a neutral directory: inside an npm
            # workspaces repo, npx would resolve the package to the
            # local workspace instead of the published one.
            cwd=tempfile.gettempdir(),
            env={k: v for k, v in os.environ.items() if k in CHILD_ENV_KEYS or k.startswith(CHILD_ENV_PREFIXES)},
        )
    except FileNotFoundError:
        return {"url": url, "error": "npx not found: Node 18+ is required to run the check.",
                "verdict": "unknown"}
    except subprocess.TimeoutExpired:
        return {"url": url, "error": f"Check timed out after {CHECK_TIMEOUT_SECONDS}s.",
                "verdict": "unknown"}
    # Exit code 1 from the CLI means "fixes found"; the JSON report is
    # still on stdout and is the result the agent needs.
    try:
        report = json.loads(proc.stdout)
    except json.JSONDecodeError:
        return {"url": url, "error": "The check produced no JSON report.",
                "stderr": proc.stderr.strip()[-500:], "verdict": "unknown"}
    if not isinstance(report, dict):
        return {"url": url, "error": "The check produced a non-object JSON report.",
                "verdict": "unknown"}
    report = dict(report)
    report["url"] = url
    report["verdict"] = verdict_for(report)
    return report


def check_only(url: str, allowed_url: str = "") -> dict:
    """Framework-free check: validate the URL, serve from the in-memory
    cache or run the CLI, and attach the deterministic `verdict`.

    `allowed_url` (optional) binds the check to one origin, as the
    CrewAI tool does; when empty (standalone use), the URL the caller
    passed is checked as-is, subject to the https/loopback rule.
    """
    if _origin(url) is None:
        return _refused(url, "Not a valid URL with a host.")
    if allowed_url and _origin(url) != _origin(allowed_url):
        return _refused(url, _REFUSED_REASON_ORIGIN)
    if not _checkable(url):
        return _refused(url, _REFUSED_REASON_SCHEME)
    key = _cache_key(url)
    cached = _cache_get(key)
    if cached is not None:
        result = dict(cached)
        result["url"] = url
        result["cached"] = True
        return result
    result = _run_cli(url)
    if result.get("verdict") in ("ok", "fixes"):
        _cache_put(key, result)
    return result


def cli_check_only(url: str) -> int:
    """Standalone check without CrewAI or an LLM.

    Prints the full result as JSON and exits 0 for verdict ok, 3 for
    verdict fixes, 1 for verdict unknown (refused, error, or no
    parseable report).
    """
    result = check_only(url)
    print(json.dumps(result, indent=2))
    if result.get("verdict") == "ok":
        return EXIT_OK
    if result.get("verdict") == "fixes":
        return EXIT_FIXES
    return EXIT_UNKNOWN


if BaseTool is not None:

    class PrepayCheckInput(BaseModel):
        url: str = Field(..., description="The full URL of the x402 paid endpoint to check.")

    class PrepayCheckTool(BaseTool):
        name: str = "x402 pre-pay check"
        description: str = (
            "Check an x402 paid endpoint BEFORE paying it. Runs the agent402 "
            "pay-server check and returns its JSON report: `fixes` (how many "
            "things are broken), `findings` (one entry per check, including "
            "the price of each payment option), `signedOrPaid` (always "
            "false) and `verdict` (`ok`, `fixes`, or `unknown` — anything "
            "that is not a clean check is `unknown`). The check sends one "
            "request without a payment header: nothing is signed or paid "
            "and no key is read. If `fixes` is greater than 0, or the "
            "verdict is not `ok`, the endpoint must not be paid."
        )
        args_schema: type[BaseModel] = PrepayCheckInput
        # The URL the operator approved; checks of any other origin are refused
        allowed_url: str = ""

        def _run(self, url: str) -> str:
            if not self.allowed_url:
                return json.dumps(_refused(url, "This tool was created without an approved endpoint."))
            return json.dumps(check_only(url, allowed_url=self.allowed_url))
else:  # pragma: no cover - crewai installed, but keep the guard symmetric

    class PrepayCheckTool:  # type: ignore[no-redef]
        """Placeholder so imports keep working without crewai installed;
        constructing it in a real agent run requires crewai."""

        def __init__(self, *args, **kwargs):
            raise ImportError("crewai is required to use PrepayCheckTool (pip install -r requirements.txt)")
