"""CrewAI tool: check an x402 paid endpoint before anything pays for it.

Runs `npx -y @agent402-dev/pay-server check <url> --json` and returns the
CLI's JSON to the agent: `fixes` (how many findings a buyer will fail on),
`findings` (level/code/message — the price is the message of the finding
with code "price") and `signedOrPaid` (always false). The check sends one
request without a payment header; nothing is signed or paid, no key is read.

Non-https URLs are refused before the CLI is even started. The one
exception is http://localhost and http://127.0.0.1 — the same exception the
check itself makes — so a local test server can be checked.
"""

import json
import subprocess
import tempfile
from urllib.parse import urlsplit

from crewai.tools import BaseTool
from pydantic import BaseModel, Field

CHECK_TIMEOUT_SECONDS = 180  # the first `npx` run downloads the pay-server package


class Check402Input(BaseModel):
    url: str = Field(
        ...,
        description="The full https URL of the paid endpoint, exactly as it would be called to pay it.",
    )


def _refused(url: str, message: str) -> str:
    # Same shape as the check CLI's own error JSON.
    return json.dumps(
        {"url": url, "fixes": None, "error": message, "findings": [], "signedOrPaid": False},
        indent=2,
    )


def _url_problem(url: str) -> str | None:
    parts = urlsplit(url)
    host = (parts.hostname or "").lower()
    if parts.scheme == "https" and host:
        return None
    if parts.scheme == "http" and host in ("localhost", "127.0.0.1"):
        return None  # local test servers only; the check makes the same exception
    return (
        "Refused before running the check: only https URLs are checked "
        "(http is allowed only for localhost / 127.0.0.1 test servers)."
    )


class Check402Tool(BaseTool):
    name: str = "check_x402_endpoint"
    description: str = (
        "Check an x402 paid endpoint before paying it. Sends one request without a payment header and reads "
        "the HTTP 402 answer: price, network, payTo and what a buyer would fail on. Returns JSON with `fixes` "
        "(number of findings a buyer will fail on), `findings` and `signedOrPaid` (always false). Nothing is "
        "signed or paid. Use it before any payment, and do not pay when fixes > 0."
    )
    args_schema: type[BaseModel] = Check402Input

    def _run(self, url: str) -> str:
        problem = _url_problem(url)
        if problem:
            return _refused(url, problem)
        try:
            proc = subprocess.run(
                ["npx", "-y", "@agent402-dev/pay-server", "check", url, "--json"],
                capture_output=True,
                text=True,
                timeout=CHECK_TIMEOUT_SECONDS,
                # Run npx from a scratch directory: inside an npm workspace
                # (like this repository itself) npx would resolve the
                # workspace's own @agent402-dev/pay-server instead of the
                # published package, and its bin does not run from source.
                cwd=tempfile.gettempdir(),
            )
        except FileNotFoundError:
            return _refused(url, "npx not found. Node 18+ is needed to run the check.")
        except subprocess.TimeoutExpired:
            return _refused(url, f"The check did not finish within {CHECK_TIMEOUT_SECONDS} seconds.")
        out = proc.stdout.strip()
        if not out:
            detail = proc.stderr.strip()[:200]
            return _refused(url, f"The check printed nothing (exit {proc.returncode}). {detail}")
        # Exit 1 from the CLI only means fixes > 0 (or the request failed, which
        # the CLI then reports as JSON too) — the JSON is the result either way.
        return out
