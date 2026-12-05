"""CrewAI custom tool: check an x402 paid endpoint before anything pays for it.

The tool runs the toolkit's own checker CLI:

    npx -y @agent402-dev/pay-server check <url> --json

That sends exactly one request to the endpoint, without a payment header.
Nothing is signed or paid and no key is read. The tool returns the CLI's JSON
report to the agent: `fixes` (how much must be fixed before a buyer's agent
could pay), `findings` (one entry per thing checked, with the price in the
`price` findings when the endpoint answers a readable 402), and
`signedOrPaid: false`.

Non-https URLs are refused before the CLI is even started. The one exception
is localhost / 127.0.0.1 over http, so the local broken-402 demo in this
folder can run — the CLI makes the same exception.
"""

import json
import shutil
import subprocess
from urllib.parse import urlparse

from crewai.tools import BaseTool
from pydantic import BaseModel, Field

LOCAL_HOSTS = {"localhost", "127.0.0.1"}
CHECK_TIMEOUT_SECONDS = 180


class Check402Input(BaseModel):
    url: str = Field(..., description="The https URL of the x402 paid endpoint to check.")


class Check402Tool(BaseTool):
    name: str = "check_x402_endpoint"
    description: str = (
        "Check an x402 paid endpoint BEFORE paying it. Sends one request with no "
        "payment header, signs and pays nothing, and returns a JSON report with "
        "'fixes' (number of problems that would stop a buyer's agent from paying), "
        "'findings' (including the price when the 402 is readable) and "
        "'signedOrPaid': false. Use this on any paid URL before deciding to pay."
    )
    args_schema: type[BaseModel] = Check402Input

    def _run(self, url: str) -> str:
        parsed = urlparse(url)
        if parsed.scheme != "https" and parsed.hostname not in LOCAL_HOSTS:
            # Refuse before starting the CLI, as the issue requires.
            return json.dumps(
                {
                    "url": url,
                    "fixes": None,
                    "error": "Refused: only https URLs are checked "
                    "(http is allowed for localhost demos only). Nothing was requested.",
                    "findings": [],
                    "signedOrPaid": False,
                }
            )
        if shutil.which("npx") is None:
            return json.dumps(
                {
                    "url": url,
                    "fixes": None,
                    "error": "npx not found. Install Node 18+ so the checker CLI can run.",
                    "findings": [],
                    "signedOrPaid": False,
                }
            )
        try:
            proc = subprocess.run(
                ["npx", "-y", "@agent402-dev/pay-server", "check", url, "--json"],
                capture_output=True,
                text=True,
                timeout=CHECK_TIMEOUT_SECONDS,
            )
        except subprocess.TimeoutExpired:
            return json.dumps(
                {
                    "url": url,
                    "fixes": None,
                    "error": f"Check timed out after {CHECK_TIMEOUT_SECONDS}s.",
                    "findings": [],
                    "signedOrPaid": False,
                }
            )
        out = (proc.stdout or "").strip()
        # The CLI prints its JSON report on stdout even when the endpoint has
        # fixes; pass it through untouched so the agent reads the real fields.
        if out:
            return out
        return json.dumps(
            {
                "url": url,
                "fixes": None,
                "error": (proc.stderr or "").strip() or f"Checker exited with {proc.returncode}.",
                "findings": [],
                "signedOrPaid": False,
            }
        )
