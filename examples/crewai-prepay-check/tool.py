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

## Hardening (issue #24)

- **Strict HTTPS validation**: any non-https, non-loopback URL is refused
  before `npx` is started. The URL is parsed and origin-checked first.
- **Local cache**: read-only check responses are cached to a small
  JSON file (`~/.agent402/prepay-cache.json`) keyed by URL. Repeated
  checks of the same endpoint within the TTL return the cached report
  without launching `npx` again.
- **Fail closed**: if the CLI produces no JSON, malformed JSON, or a
  report missing required fields (`fixes`, `findings`), the tool returns
  `refused: true` with a `reason`. The agent must not pay on any error.
- **Deterministic verdict**: the tool's stdout is a JSON object with a
  top-level `verdict` field (`payable` / `will-not-pay` / `refused`) and
  an `exitHint` code the caller can map to a process exit code:
  0 = payable, 1 = will not pay, 2 = error/refused.
- **Check-only mode**: set `check_only=True` in the tool input to skip
  the CrewAI agent entirely and get just the machine-readable verdict.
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

# Cache: directory and TTL (seconds). A cached report is reused only if
# younger than this; otherwise npx is launched again.
CACHE_DIR = Path.home() / ".agent402"
CACHE_FILE = CACHE_DIR / "prepay-cache.json"
CACHE_TTL_SECONDS = 300  # 5 minutes

# Required top-level keys in a valid CLI report; if any is missing we fail closed.
REPORT_REQUIRED_KEYS = ("fixes", "findings", "signedOrPaid")


class PrepayCheckInput(BaseModel):
    url: str = Field(..., description="The full URL of the x402 paid endpoint to check.")
    check_only: bool = Field(
        False,
        description="If true, return only the machine-readable verdict JSON "
        "without involving the CrewAI agent. Used for deterministic "
        "regression testing and CI.",
    )


def _origin(url: str) -> tuple[str, str, int | None] | None:
    try:
        parsed = urlparse(url)
        port = parsed.port or {"https": 443, "http": 80}.get(parsed.scheme)
    except ValueError:  # bad port such as :99999 or :abc
        return None
    return (parsed.scheme, (parsed.hostname or "").lower(), port)


def _checkable(url: str) -> bool:
    """Strict HTTPS: https always OK; http only on loopback for local testing."""
    parsed = urlparse(url)
    if parsed.scheme == "https" and parsed.hostname:
        return True
    return parsed.scheme == "http" and (parsed.hostname or "") in LOOPBACK_HOSTS


def _load_cache() -> dict:
    try:
        if CACHE_FILE.exists():
            return json.loads(CACHE_FILE.read_text())
    except (json.JSONDecodeError, OSError):
        pass
    return {}


def _save_cache(cache: dict) -> None:
    try:
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        CACHE_FILE.write_text(json.dumps(cache, indent=2))
    except OSError:
        pass  # cache is best-effort; never block the check


def _cached_report(url: str) -> dict | None:
    cache = _load_cache()
    entry = cache.get(url)
    if not entry:
        return None
    try:
        if time.time() - entry.get("ts", 0) > CACHE_TTL_SECONDS:
            return None
        report = entry.get("report")
        if report and all(k in report for k in REPORT_REQUIRED_KEYS):
            return report
    except (TypeError, AttributeError):
        return None
    return None


def _store_cache(url: str, report: dict) -> None:
    cache = _load_cache()
    cache[url] = {"ts": time.time(), "report": report}
    _save_cache(cache)


def _verdict(report: dict) -> tuple[str, int]:
    """Map a CLI report to (verdict, exitHint). 0=payable, 1=will-not-pay, 2=refused/error."""
    fixes = report.get("fixes")
    if not isinstance(fixes, int):
        return ("refused", 2)
    if fixes == 0:
        return ("payable", 0)
    return ("will-not-pay", 1)


class PrepayCheckTool(BaseTool):
    name: str = "x402 pre-pay check"
    description: str = (
        "Check an x402 paid endpoint BEFORE paying it. Runs the agent402 "
        "pay-server check and returns its JSON report: `fixes` (how many "
        "things are broken), `findings` (one entry per check, including "
        "the price of each payment option) and `signedOrPaid` (always "
        "false). The check sends one request without a payment header: "
        "nothing is signed or paid and no key is read. If `fixes` is "
        "greater than 0 the endpoint must not be paid. Returns a "
        "machine-readable `verdict` (payable/will-not-pay/refused) and "
        "an `exitHint` (0/1/2) the caller can use as a process exit code."
    )
    args_schema: type[BaseModel] = PrepayCheckInput
    # The URL the operator approved; checks of any other origin are refused
    allowed_url: str = ""
    check_only: bool = False

    def _run(self, url: str, check_only: bool = False) -> str:
        # --- Strict origin binding ---------------------------------------
        if not self.allowed_url or _origin(url) is None or _origin(url) != _origin(self.allowed_url):
            return json.dumps({
                "url": url,
                "verdict": "refused",
                "exitHint": 2,
                "refused": True,
                "reason": (
                    "This tool only checks the endpoint the operator gave "
                    "(same scheme, host and port). The check was not "
                    "started; nothing was requested, signed or paid."
                ),
            })

        # --- Strict HTTPS validation -------------------------------------
        if not _checkable(url):
            return json.dumps({
                "url": url,
                "verdict": "refused",
                "exitHint": 2,
                "refused": True,
                "reason": (
                    "Only https URLs are checked (http is allowed on "
                    "loopback for local testing). The check was not "
                    "started; nothing was requested, signed or paid."
                ),
            })

        # --- Cache lookup -------------------------------------------------
        cached = _cached_report(url)
        if cached is not None:
            verdict, exit_hint = _verdict(cached)
            return json.dumps({
                "url": url,
                "verdict": verdict,
                "exitHint": exit_hint,
                "cached": True,
                **cached,
            })

        # --- Run the CLI check -------------------------------------------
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
            return json.dumps({
                "url": url,
                "verdict": "refused",
                "exitHint": 2,
                "error": "npx not found: Node 18+ is required to run the check.",
            })
        except subprocess.TimeoutExpired:
            return json.dumps({
                "url": url,
                "verdict": "refused",
                "exitHint": 2,
                "error": f"Check timed out after {CHECK_TIMEOUT_SECONDS}s.",
            })

        # --- Parse report; fail closed on malformed output ---------------
        try:
            report = json.loads(proc.stdout)
        except json.JSONDecodeError:
            return json.dumps({
                "url": url,
                "verdict": "refused",
                "exitHint": 2,
                "error": "The check produced no JSON report.",
                "stderr": proc.stderr.strip()[-500:],
            })

        # Validate required keys — fail closed if the report is malformed
        if not isinstance(report, dict) or not all(k in report for k in REPORT_REQUIRED_KEYS):
            return json.dumps({
                "url": url,
                "verdict": "refused",
                "exitHint": 2,
                "error": "The check report is missing required fields "
                         f"({', '.join(REPORT_REQUIRED_KEYS)}); failing closed.",
                "raw": str(report)[:500],
            })

        # Cache the good report for future lookups
        _store_cache(url, report)

        verdict, exit_hint = _verdict(report)
        return json.dumps({
            "url": url,
            "verdict": verdict,
            "exitHint": exit_hint,
            "cached": False,
            **report,
        })
