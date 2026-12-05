"""A CrewAI tool that reads an x402 endpoint's 402 before anything pays for it.

It runs the free pay-server check (one request, no payment header, nothing signed or paid,
no key read) and hands the JSON to the agent: `fixes`, `findings`, and the amounts.
"""

import json
import shutil
import subprocess
import tempfile
from urllib.parse import urlsplit

from crewai.tools import BaseTool
from pydantic import BaseModel, Field

CHECK_TIMEOUT_SECONDS = 120
LOCAL_HOSTS = ("127.0.0.1", "localhost")


class PrePayCheckInput(BaseModel):
    url: str = Field(description="The https URL of the paid x402 endpoint to check.")


def check_url(url: str) -> str:
    """Return the pay-server check JSON for `url`, or an error JSON without running anything."""
    url = url.strip()
    parts = urlsplit(url)
    scheme = parts.scheme.lower()
    # Same rule as the CLI: https, and http only on this machine for the local demo below.
    if scheme != "https" and not (scheme == "http" and parts.hostname in LOCAL_HOSTS):
        return json.dumps(
            {
                "url": url,
                "fixes": None,
                "error": "Refused: give an https URL (http is only allowed on localhost). Nothing was run, signed or paid.",
                "findings": [],
                "signedOrPaid": False,
            }
        )
    npx = shutil.which("npx")
    if npx is None:
        return json.dumps(
            {
                "url": url,
                "fixes": None,
                "error": "npx was not found; Node.js 18+ is needed for the check. Nothing was run, signed or paid.",
                "findings": [],
                "signedOrPaid": False,
            }
        )
    try:
        done = subprocess.run(
            [npx, "-y", "@agent402-dev/pay-server", "check", url, "--json"],
            capture_output=True,
            text=True,
            timeout=CHECK_TIMEOUT_SECONDS,
            # Outside any Node project: npm would otherwise run a local package of the same
            # name (this repository has one) instead of the published check.
            cwd=tempfile.gettempdir(),
        )
    except subprocess.TimeoutExpired:
        return json.dumps(
            {
                "url": url,
                "fixes": None,
                "error": f"The check did not finish within {CHECK_TIMEOUT_SECONDS} seconds. Nothing was signed or paid.",
                "findings": [],
                "signedOrPaid": False,
            }
        )
    try:
        return json.dumps(json.loads(done.stdout))
    except json.JSONDecodeError:
        detail = (done.stderr or done.stdout).strip().splitlines()
        return json.dumps(
            {
                "url": url,
                "fixes": None,
                "error": f"The check printed no JSON (exit code {done.returncode}): {detail[-1] if detail else 'no output'}",
                "findings": [],
                "signedOrPaid": False,
            }
        )


class PrePayCheckTool(BaseTool):
    name: str = "prepay_check"
    description: str = (
        "Check an x402 paid endpoint BEFORE paying it. Sends one request without a payment header "
        "(nothing signed or paid, no key read) and returns JSON with `fixes` (how many things stop "
        "a buyer), `findings`, and the USDC amounts the endpoint asks. Never pay when fixes > 0."
    )
    args_schema: type[BaseModel] = PrePayCheckInput

    def _run(self, url: str) -> str:
        return check_url(url)


if __name__ == "__main__":
    import sys

    print(check_url(sys.argv[1]))
