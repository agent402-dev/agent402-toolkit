"""CrewAI tool: check an x402 paid endpoint before anything pays for it.

The tool runs `npx -y @agent402-dev/pay-server check <url> --json` and
returns the CLI's JSON report to the agent: how many things need fixing
(`fixes`), the per-item `findings` (including the price of each payment
option) and `signedOrPaid` (always false — the check sends one request
without a payment header; nothing is signed or paid, and no key is read).
"""

import json
import os
import subprocess
import tempfile
from typing import Any
from urllib.parse import urlparse

from crewai.tools import BaseTool
from pydantic import BaseModel, Field

PAY_SERVER_PACKAGE = "@agent402-dev/pay-server@0.15.6"
CHILD_ENV_KEYS = (
    "PATH",
    "HOME",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "SYSTEMROOT",
    "TEMP",
    "TMP",
    "TMPDIR",
    "HTTPS_PROXY",
    "HTTP_PROXY",
    "NO_PROXY",
    "https_proxy",
    "http_proxy",
    "no_proxy",
    "NODE_EXTRA_CA_CERTS",
    "SSL_CERT_FILE",
)
CHILD_ENV_PREFIXES = ("npm_config_", "NPM_CONFIG_")
LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1"}
CHECK_TIMEOUT_SECONDS = 120

_REPORT_CACHE: dict[tuple[str, str, bool], str] = {}


class PrepayCheckInput(BaseModel):
    url: str = Field(..., description="The full URL of the x402 paid endpoint to check.")


def _origin(url: str) -> tuple[str, str, int | None] | None:
    try:
        parsed = urlparse(url)
        port = parsed.port or {"https": 443, "http": 80}.get(parsed.scheme)
    except ValueError:
        return None
    if not parsed.scheme or not parsed.hostname:
        return None
    return (parsed.scheme.lower(), parsed.hostname.lower(), port)


def _checkable(url: str, *, strict_https: bool = False) -> bool:
    try:
        parsed = urlparse(url)
    except ValueError:
        return False
    scheme = (parsed.scheme or "").lower()
    host = (parsed.hostname or "").lower()
    if scheme == "https" and bool(host):
        return True
    if strict_https:
        return False
    return scheme == "http" and host in LOOPBACK_HOSTS


def _validate_report(payload: Any) -> tuple[bool, str]:
    if not isinstance(payload, dict):
        return False, "Report root must be a JSON object."
    fixes = payload.get("fixes")
    if isinstance(fixes, bool) or not isinstance(fixes, int) or fixes < 0:
        return False, "Report missing valid non-negative integer `fixes`."
    findings = payload.get("findings")
    if not isinstance(findings, list):
        return False, "Report missing valid `findings` list."
    return True, ""


class PrepayCheckTool(BaseTool):
    name: str = "x402 pre-pay check"
    description: str = (
        "Check an x402 paid endpoint BEFORE paying it. Runs the agent402 "
        "pay-server check and returns its JSON report: `fixes` (how many "
        "things are broken), `findings` (one entry per check, including "
        "the price of each payment option) and `signedOrPaid` (always "
        "false). The check sends one request without a payment header: "
        "nothing is signed or paid and no key is read. If `fixes` is "
        "greater than 0 the endpoint must not be paid."
    )
    args_schema: type[BaseModel] = PrepayCheckInput
    allowed_url: str = ""
    strict_https: bool = False

    def _run(self, url: str) -> str:
        cache_key = (url, self.allowed_url, self.strict_https)
        if cache_key in _REPORT_CACHE:
            return _REPORT_CACHE[cache_key]

        target_origin = _origin(url)
        approved_origin = _origin(self.allowed_url)
        if not self.allowed_url or target_origin is None or target_origin != approved_origin:
            result = json.dumps(
                {
                    "url": url,
                    "refused": True,
                    "reason": (
                        "This tool only checks the endpoint the operator gave "
                        "(same scheme, host and port). The check was not "
                        "started; nothing was requested, signed or paid."
                    ),
                }
            )
            _REPORT_CACHE[cache_key] = result
            return result

        if not _checkable(url, strict_https=self.strict_https):
            reason = (
                "Strict HTTPS mode is enabled: only https:// URLs are allowed."
                if self.strict_https
                else (
                    "Only https URLs are checked (http is allowed on "
                    "loopback for local testing). The check was not "
                    "started; nothing was requested, signed or paid."
                )
            )
            result = json.dumps(
                {
                    "url": url,
                    "refused": True,
                    "reason": reason,
                }
            )
            _REPORT_CACHE[cache_key] = result
            return result

        try:
            proc = subprocess.run(
                ["npx", "-y", PAY_SERVER_PACKAGE, "check", url, "--json"],
                capture_output=True,
                text=True,
                timeout=CHECK_TIMEOUT_SECONDS,
                cwd=tempfile.gettempdir(),
                env={
                    k: v
                    for k, v in os.environ.items()
                    if k in CHILD_ENV_KEYS or k.startswith(CHILD_ENV_PREFIXES)
                },
            )
        except FileNotFoundError:
            return json.dumps(
                {
                    "url": url,
                    "error": "npx not found: Node 18+ is required to run the check.",
                }
            )
        except subprocess.TimeoutExpired:
            return json.dumps(
                {"url": url, "error": f"Check timed out after {CHECK_TIMEOUT_SECONDS}s."}
            )

        try:
            report = json.loads(proc.stdout)
        except json.JSONDecodeError:
            return json.dumps(
                {
                    "url": url,
                    "refused": True,
                    "error": "Malformed check output: JSON report could not be decoded.",
                    "stderr": proc.stderr.strip()[-500:],
                }
            )

        valid, validation_err = _validate_report(report)
        if not valid:
            return json.dumps(
                {
                    "url": url,
                    "refused": True,
                    "error": f"Malformed check report: {validation_err}",
                }
            )

        serialized = json.dumps(report)
        _REPORT_CACHE[cache_key] = serialized
        return serialized
