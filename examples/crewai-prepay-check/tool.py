"""CrewAI tool: check an x402 endpoint's 402 answer before anything pays it.

Runs `npx -y @agent402-dev/pay-server check <url> --json`: one request without a
payment header. Nothing is signed or paid, and no key or wallet is read.
"""

import json
import subprocess
import tempfile
from urllib.parse import urlparse

from crewai.tools import BaseTool
from pydantic import BaseModel, Field

PAY_SERVER = "@agent402-dev/pay-server@0.15.0"
# The CLI also accepts plain http on these hosts, for a seller testing locally.
LOCAL_HOSTS = {"127.0.0.1", "localhost"}


class Check402Input(BaseModel):
    url: str = Field(..., description="The https URL of the paid x402 endpoint.")


def url_problem(url: str) -> str | None:
    """Why the check is not started for this URL, or None."""
    try:
        parsed = urlparse(url)
    except ValueError:
        return "Not a valid URL."
    if not parsed.hostname:
        return "Not a valid URL."
    if parsed.scheme == "https":
        return None
    if parsed.scheme == "http" and parsed.hostname in LOCAL_HOSTS:
        return None
    return "Refused: only https URLs are checked (plain http only on localhost)."


def run_check402(url: str, timeout: float = 90) -> dict:
    """The CLI's JSON report: url, fixes, findings, signedOrPaid."""
    problem = url_problem(url)
    if problem:
        # The CLI is not started at all for a refused URL.
        return {"url": url, "fixes": 1, "refused": problem, "findings": [], "signedOrPaid": False}
    proc = subprocess.run(
        ["npx", "-y", PAY_SERVER, "check", url, "--json"],
        capture_output=True,
        text=True,
        timeout=timeout,
        check=False,  # the CLI exits non-zero when it finds fixes; the JSON is still on stdout
        # Outside this repo: here npx would pick the unbuilt workspace package.
        cwd=tempfile.gettempdir(),
    )
    try:
        return json.loads(proc.stdout)
    except json.JSONDecodeError:
        error = (proc.stderr or proc.stdout).strip()[-500:]
        return {"url": url, "fixes": 1, "error": f"check failed: {error}", "findings": [], "signedOrPaid": False}


class Check402Tool(BaseTool):
    name: str = "check_x402_endpoint"
    description: str = (
        "Check an x402 paid endpoint before paying it. Sends one request without a payment "
        "header and returns the JSON report: 'fixes' (number of problems a paying client would hit), "
        "'findings' (level fix/note/ok with a message; the 'price' findings give network, asset and amount) "
        "and 'signedOrPaid' (always false). Nothing is signed or paid. Do not pay when fixes > 0."
    )
    args_schema: type[BaseModel] = Check402Input

    def _run(self, url: str) -> str:
        return json.dumps(run_check402(url), indent=2)
