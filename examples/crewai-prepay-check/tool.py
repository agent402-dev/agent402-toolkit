"""CrewAI tool: check an x402 paid endpoint before anything pays for it.

The tool runs `npx -y @agent402-dev/pay-server check <url> --json` and
returns the CLI's JSON report to the agent: how many things need fixing
(`fixes`), the per-item `findings` (including the price of each payment
option) and `signedOrPaid` (always false — the check sends one request
without a payment header; nothing is signed or paid, and no key is read).

Hardening (issue #25):
  * strict https validation before the CLI is launched (http only on loopback)
  * in-process cache (5 minute TTL, never shared between processes)
  * fail closed: malformed or incomplete CLI output -> verdict "refused"
  * deterministic verdict (`payable` / `will-not-pay` / `refused`) plus an
    `exitHint` (0/1/2) that maps directly to a process exit code
  * `check_only(url)` returns the same JSON without any CrewAI agent
  * `local_broken402.py` serves a self-signed broken 402 for the will-not-pay case

The tool is bound to the origin (scheme, host and port) the operator
approved: text from a seller's 402 answer cannot make the agent check a
different host or port. The CLI runs at an exact version and gets only
the environment npx needs, not the LLM keys of this process.
"""

import json
import os
import subprocess
import tempfile
import time
from pathlib import Path
from urllib.parse import urlparse

from crewai.tools import BaseTool
from pydantic import BaseModel, Field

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

# Verdict -> process exit code. 0 only when the endpoint is safe to pay.
EXIT_HINTS = {"payable": 0, "will-not-pay": 1, "refused": 2}
# In-process cache only: a file under the home directory could be written by
# any local process and would make an endpoint look payable without a new check.
CACHE_TTL_SECONDS = 300
_CACHE: dict[str, tuple[float, dict]] = {}


class PrepayCheckInput(BaseModel):
    url: str = Field(..., description="The full URL of the x402 paid endpoint to check.")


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


def _cache_get(url: str):
    """Return a cached report for url while it is younger than the TTL."""
    entry = _CACHE.get(url)
    if not entry:
        return None
    at, report = entry
    if time.time() - at > CACHE_TTL_SECONDS:
        _CACHE.pop(url, None)
        return None
    return dict(report)


def _cache_put(url: str, report: dict) -> None:
    _CACHE[url] = (time.time(), dict(report))


def _refused(url: str, reason: str) -> dict:
    return {"url": url, "refused": True, "verdict": "refused", "exitHint": EXIT_HINTS["refused"], "reason": reason}


def _finalize(url: str, report, returncode: int | None = None) -> dict:
    """Map a CLI report to a deterministic verdict; anything odd fails closed."""
    if not isinstance(report, dict):
        return _refused(url, "The check produced no JSON object; refusing to pay.")
    fixes = report.get("fixes")
    if not isinstance(fixes, int) or isinstance(fixes, bool) or fixes < 0:
        return _refused(url, "The check report has no usable `fixes` count; refusing to pay.")
    verdict = "payable" if fixes == 0 else "will-not-pay"
    # The CLI exits 0 when nothing needs fixing and 1 when findings need fixing.
    # A mismatch means we cannot trust either signal, so fail closed.
    if returncode is not None:
        expected = 0 if fixes == 0 else 1
        if returncode != expected:
            return _refused(
                url,
                f"The check exited with code {returncode}, which does not match the "
                f"reported `fixes` count ({fixes}); refusing to pay.",
            )
    out = dict(report)
    out["url"] = url
    out["verdict"] = verdict
    out["exitHint"] = EXIT_HINTS[verdict]
    out["refused"] = False
    return out


def run_check(url: str, allowed_url: str = "", use_cache: bool = True) -> dict:
    """Check one URL and return the verdict dict. Never raises for network/CLI problems."""
    if not allowed_url or _origin(url) is None or _origin(url) != _origin(allowed_url):
        return _refused(url, "This tool only checks the endpoint the operator gave "
                             "(same scheme, host and port). The check was not started.")
    if not _checkable(url):
        return _refused(url, "Only https URLs are checked (http is allowed on loopback "
                             "for local testing). The check was not started.")

    if use_cache:
        cached = _cache_get(url)
        if cached is not None:
            out = dict(cached)
            out["cached"] = True
            return out
    else:
        # A forced fresh check invalidates any previous verdict up front: the
        # check may return early (timeout, missing npx, unreadable JSON) and an
        # old "payable" entry must not survive that.
        _CACHE.pop(url, None)

    try:
        proc = subprocess.run(
            ["npx", "-y", PAY_SERVER_PACKAGE, "check", url, "--json"],
            capture_output=True,
            text=True,
            timeout=CHECK_TIMEOUT_SECONDS,
            cwd=tempfile.gettempdir(),
            env={k: v for k, v in os.environ.items() if k in CHILD_ENV_KEYS or k.startswith(CHILD_ENV_PREFIXES)},
        )
    except FileNotFoundError:
        return _refused(url, "npx not found: Node 18+ is required to run the check.")
    except subprocess.TimeoutExpired:
        return _refused(url, f"Check timed out after {CHECK_TIMEOUT_SECONDS}s; refusing to pay.")

    try:
        report = json.loads(proc.stdout)
    except (json.JSONDecodeError, TypeError):
        tail = (proc.stderr or "")[-500:]
        reason = "The check produced no JSON report; refusing to pay."
        if tail:
            reason = f"{reason} Last stderr output: {tail!r}"
        return _refused(url, reason)

    out = _finalize(url, report, proc.returncode)
    if out.get("verdict") in ("payable", "will-not-pay"):
        _cache_put(url, out)
    else:
        # A fresh check that ends in "refused" must invalidate any stale entry,
        # otherwise a later default call could still return the old verdict.
        _CACHE.pop(url, None)
    return out


def check_only(url: str, allowed_url: str = "") -> str:
    """Machine-readable check with no CrewAI agent involved."""
    return json.dumps(run_check(url, allowed_url=allowed_url or url))


class PrepayCheckTool(BaseTool):
    name: str = "x402 pre-pay check"
    description: str = (
        "Check an x402 paid endpoint BEFORE paying it. Runs the agent402 "
        "pay-server check and returns its JSON report: `fixes` (how many "
        "things are broken), `findings` (one entry per check, including "
        "the price of each payment option), `signedOrPaid` (always "
        "false), plus a deterministic `verdict` (payable / will-not-pay / "
        "refused) and `exitHint` (0/1/2). Pay only when verdict is payable."
    )
    args_schema: type[BaseModel] = PrepayCheckInput
    # The URL the operator approved; checks of any other origin are refused
    allowed_url: str = ""

    def _run(self, url: str) -> str:
        return json.dumps(run_check(url, allowed_url=self.allowed_url))

